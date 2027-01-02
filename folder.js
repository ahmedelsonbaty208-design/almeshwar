/**
 * The news folder on Google Drive, read by the iPhone itself. Same rules as Folder.kt, Identity.kt and Stories.kt in the
 * Android app: only news that isn't here yet is added, and nothing is ever removed.
 */
import { all, FOLDER_PICTURE, get, iso, normalize, reload, setMeta, transact } from "./core.js";

// The folder's address is typed by the user too: this file is public, and the folder opens for anyone with the link.
const API = "https://www.googleapis.com/drive/v3/files";
const MAX_FILE = 100e6, EVERY = 30 * 60000;
export const LOCAL = "folder-";  // starts the id of what a phone found itself
const ERRORS = {
  Network: "تعذر الوصول إلى Google Drive. تأكد من الإنترنت ثم حاول مرة أخرى.",
  WrongLink: "رابط الفولدر غير صحيح. انسخه من Google Drive كاملًا.",
  WrongKey: "مفتاح Google غير صحيح. انسخه كاملًا من صفحة المفاتيح.",
  ApiOff: "المفتاح صحيح، لكن Google Drive API غير مفعّل. افتح صفحة التشغيل واضغط Enable، ثم انتظر دقائق وحاول مرة أخرى.",
  NotShared: "لم تظهر ملفات السنوات. تأكد أن مشاركة الفولدر «أي شخص معه الرابط» وأن الأسماء مثل \u20662026.pdf\u2069.",
  Refused: "رفض Google الطلب. إذا وضعت قيودًا على المفتاح فاسمح له باستخدام Google Drive API، وبدون قيود على التطبيقات.",
  Unreadable: "تعذرت قراءة الملف. ربما ليس من ملفات السنوات أو تغيّرت طريقة إنشائه، ولم يُضف منه شيء.",
};
class FolderError extends Error { constructor(reason) { super(ERRORS[reason] ?? ERRORS.Unreadable); this.reason = reason; } }

// ---- The user's key, encrypted with one that the browser never hands out.
const sealer = async () => {
  const old = await get("meta", "folder_sealer");
  if (old) return old;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await setMeta("folder_sealer", key);
  return key;
};
export const connected = async () => Boolean(await get("meta", "folder_key"));
export async function connect(text, link) {
  const key = text.trim(), id = /^https:\/\/drive\.google\.com\/.*?folders\/([\w-]{15,100})(?=[/?#]|$)/.exec(link.trim())?.[1];
  if (!id) throw new FolderError("WrongLink");
  if (!/^[\w\-.]{20,200}$/.test(key)) throw new FolderError("WrongKey");
  await list(key, id);  // kept only after Google has accepted it
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealer(), new TextEncoder().encode(JSON.stringify({ key, id })));
  await setMeta("folder_key", { iv, sealed });
  navigator.storage?.persist?.();  // asks the phone not to clear the archive
}
export const disconnect = () => transact(["meta"], (s) => { s("meta").delete("folder_key"); });
async function savedKey() {
  const kept = await get("meta", "folder_key");
  if (!kept) throw new FolderError("WrongKey");
  return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: kept.iv }, await sealer(), kept.sealed)));
}

// ---- Google Drive.
async function ask(key, address) {
  let response;
  try {
    // In a header, so that the key never appears in an address.
    response = await fetch(address, { headers: { "X-Goog-Api-Key": key }, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
  } catch { throw new FolderError("Network"); }
  if (response.ok) return response;
  const body = await response.text().catch(() => "");
  throw new FolderError(response.status >= 500 || response.status === 429 ? "Network"
    : /accessNotConfigured|SERVICE_DISABLED/.test(body) ? "ApiOff" : response.status === 404 ? "NotShared"
      : response.status === 400 || /API_KEY_INVALID|keyInvalid/.test(body) ? "WrongKey" : "Refused");
}
async function list(key, id) {
  const files = [];
  let token = "";
  do {
    const query = new URLSearchParams({ q: `'${id}' in parents and trashed = false and mimeType = 'application/pdf'`,
      fields: "nextPageToken,files(id,name,md5Checksum,size)", pageSize: "200", ...(token && { pageToken: token }) });
    const page = await (await ask(key, `${API}?${query}`)).json().catch(() => { throw new FolderError("Network"); });
    files.push(...(page.files ?? []));
    token = page.nextPageToken;
  } while (token);
  const years = files.filter((f) => /^20\d\d\.pdf$/.test(f.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  if (!years.length) throw new FolderError("NotShared");  // what Google answers for a folder that isn't shared, too
  return years;
}

/** Reads one PDF in the background, so the screen keeps working. */
function read(buffer) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./reader.js", import.meta.url), { type: "module" });
    const end = (finish, value) => { worker.terminate(); finish(value); };
    worker.onmessage = ({ data }) => (data.error ? end(reject, new FolderError(data.error)) : end(resolve, data.clippings));
    worker.onerror = () => end(reject, new FolderError("Unreadable"));
    worker.postMessage(buffer, [buffer]);
  }).then((clippings) => {
    // Words cut in pieces: the files are made in another way now, and half-read news must not get in.
    if (!clippings.length || clippings.some((c) => (c.headline + c.text).includes("نا صر"))) throw new FolderError("Unreadable");
    return clippings;
  });
}

let running = null;
export const isReading = () => running !== null;
export const isDue = async () => Math.abs(Date.now() - ((await get("meta", "folder_last")) ?? 0)) > EVERY;
/**
 * Reads the files that changed. Returns how many articles were new. One file that can't be read doesn't hold up the
 * others; a quiet run doesn't download that version of it again.
 */
export function check(progress = () => {}, quiet = false) {
  running ??= (async () => {
    const { key, id } = await savedKey();
    let added = 0;
    const unreadable = [];
    for (const file of await list(key, id)) {
      const mark = `folder_read:${file.id}`, bad = `folder_bad:${file.id}`;
      if (file.md5Checksum && (await get("meta", mark)) === file.md5Checksum) continue;
      if (quiet && file.md5Checksum && (await get("meta", bad)) === file.md5Checksum) continue;
      try {
        if (Number(file.size ?? 0) > MAX_FILE) throw new FolderError("Unreadable");
        progress(file.name);
        const response = await ask(key, `${API}/${encodeURIComponent(file.id)}?alt=media`);
        const content = await response.arrayBuffer().catch(() => { throw new FolderError("Network"); });
        added += await add(await read(content), [mark, file.md5Checksum]);
      } catch (e) {
        if (e.reason !== "Unreadable") throw e;  // no connection, or the key: the other files would fail too
        unreadable.push(file.name);
        if (file.md5Checksum) await setMeta(bad, file.md5Checksum);
      }
    }
    await setMeta("folder_last", Date.now());
    await reload();
    if (unreadable.length) throw new Error(`تعذرت قراءة \u2066${unreadable.join(", ")}\u2069. المواد الجديدة من بقية الملفات: ${added}.`);
    return added;
  })().finally(() => { running = null; });
  return running;
}

// ---- Is this text about him, and how sure is that? (identity.py)
const NOT_IN_WORD = "(?<![\\p{L}\\p{N}])", WORD_ENDS = "(?![\\p{L}\\p{N}])";
const terms = (...texts) => texts.map((t) => new RegExp(`${NOT_IN_WORD}(?:[وفب]?(?:ال|لل)?دكتور)?[وفبلك]?${normalize(t)}${WORD_ENDS}`, "gu"));
const FULL = terms("محمود سعيد حسن جمعة");
const NAME = terms("محمود سعيد", "محمود السعيد", "Mahmoud Saeed", "Mahmoud Said", "Mahmoud Saied");
const ROLE = terms("مدير معهد ناصر", "مدير عام معهد ناصر", "مدير مستشفى معهد ناصر", "مدير عام مستشفى معهد ناصر",
  "عميد معهد ناصر", "Director of Nasser Institute", "Director General of Nasser Institute");
const INSTITUTION = terms("معهد ناصر", "Nasser Institute");
const CONTEXT = terms("وزارة الصحة", "المراكز الطبية المتخصصة", "وزير الصحة", "مدينة النيل الطبية", "Ministry of Health");
const NEGATIVE = terms("متحف", "الفنان التشكيلي", "لوحة", "لوحات", "معرض", "فن تشكيلي", "الممثل", "لاعب", "المباراة");
const HONORIFICS = new Set("د دكتور الدكتور للدكتور والدكتور بالدكتور طبيب الطبيب dr doctor prof".split(" "));
const FIRST_NAMES = new Set(normalize("أحمد محمد مصطفى علي حسن حسين إبراهيم خالد عمر عمرو كريم يوسف طارق هشام أيمن أشرف شريف سامي وائل ياسر عادل هاني إسلام عبدالله عبدالرحمن مي منى سارة نهى هبة دينا مريم فاطمة نورهان رانيا شيماء أسماء ياسمين إيمان").split(" "));
const FORMER = new RegExp(`^ (?:ال)?(?:سابق|اسبق)${WORD_ENDS}`, "u"), DEPUTY = /(?:نايب|وكيل|مساعد) (?:ال)?$/;
const SAME_NAME_PLACE = /(?:متحف|مركز|قاعه|متاحف|لوحه|لوحات|شارع|مدرسه) (?:الفنان )?$/;
const hits = (list_, text) => list_.flatMap((t) => [...text.matchAll(t)].map((m) => ({ word: m[0], before: text.slice(0, m.index), after: text.slice(m.index + m[0].length) })));
const has = (list_, text) => hits(list_, text).length > 0;

function score({ word, before, after }, text) {
  if (SAME_NAME_PLACE.test(before)) return { confidence: 5, mentionType: "ambiguous" };
  const previous = before.trim().split(" ").at(-1), titled = HONORIFICS.has(previous) || word.includes("دكتور");
  const near = has(INSTITUTION, `${before.slice(-160)} ${after.slice(0, 160)}`);
  let n = near ? 95 : has(INSTITUTION, text) ? (titled ? 88 : 75) : has(CONTEXT, text) ? (titled ? 65 : 55) : 30;
  if (FIRST_NAMES.has(previous)) n -= 45;
  n -= Math.min(near ? 8 : 50, NEGATIVE.filter((t) => has([t], text)).length * (near ? 2 : 20));
  n = Math.max(0, Math.min(100, n));
  return { confidence: n, mentionType: n >= 50 ? "direct" : "ambiguous" };
}
function role(text, published) {
  const found = hits(ROLE, text).filter((x) => !DEPUTY.test(x.before));
  if (!found.length) return null;
  if (found.every((x) => FORMER.test(x.after)) || published < "2020-09-14") return { confidence: 10, mentionType: "ambiguous" };
  return { confidence: 70, mentionType: "indirect" };
}
export function assess(headline, body, published) {
  const text = normalize(`${headline}\n${body}`);
  const best = has(FULL, text) ? { confidence: 98, mentionType: "direct" }
    : hits(NAME, text).map((x) => score(x, text)).reduce((a, b) => (a && a.confidence >= b.confidence ? a : b), null) ?? role(text, published);
  if (!best) return null;
  const passages = [...new Set(sentences(body).filter((s) => has([...FULL, ...NAME, ...ROLE], normalize(s))))].slice(0, 5);
  return { ...best, passages, verification: best.confidence >= 85 ? "confirmed" : best.confidence >= 50 ? "review" : "excluded" };
}

// "د." and "أ.د." and "اد." are titles, not the end of a sentence.
const TITLE_DOT = new RegExp(`${NOT_IN_WORD}(أ\\.\\s*د|ا\\.\\s*د|[أا]?د|أ|م|Dr|Prof)\\.`, "giu");
export const sentences = (text) => text.replace(TITLE_DOT, (m) => m.replaceAll(".", "\ue000")).split(/(?<=[.!?؟؛])\s+|\n+/)
  .map((p) => p.replaceAll("\ue000", ".").trim()).filter(Boolean);
export const shorten = (text, limit) => (text.length <= limit ? text : `${text.slice(0, limit).replace(/ [^ ]*$/, "")}…`);

const RULES = Object.entries({  // the first rule that matches wins (classify.py)
  appointment: "تعيين تكليف مديرا",
  award: "جايزه تكريم يكرم يحصد حصول تحصد المركز_الاول المركز_الثاني المركز_الثالث المثاليين افضل",
  conference: "موتمر ندوه ورشه يوم_علمي اليوم_العلمي يوما_علميا جلسه_علميه فعالي اليوم_العالمي يوما_توعويا احتفال يحتفل مبادره",
  cooperation: "اتفاقيه تعاون التعاون وفد وفدا الوفد",
  visit: "يزور زياره يتفقد يتفقدان تفقد يطمين يستقبل استقبل",
  development: "تطوير افتتاح مشروع مدينه انشاء انشاءات تزويد اجهزه",
  medical: "جراح علاج عمليه ينقذ انقاذ مرضي مرض زراعه الطفل طفل فحوصات اورام",
}).map(([name, words]) => [name, new RegExp(`${NOT_IN_WORD}[وفبلك]?(?:ال|ل)?(?:${words.replaceAll(" ", "|").replaceAll("_", " ")})`, "u")]);
export function classify(headline) {
  if (/^\s*(?:د\.?\s*|الدكتور\s*)?(?:مدير|عميد|محمود سعيد)[^:]{0,45}:/.test(headline)) return "statement";
  const text = normalize(headline);
  return RULES.find(([, rule]) => rule.test(text))?.[0] ?? "general";
}

// ---- Which reports tell the same story, and which are one site's repeat? (stories.py)
const COMMON = new Set(normalize("معهد ناصر بمعهد لمعهد مستشفى بمستشفى للبحوث والعلاج مدير الدكتور د محمود سعيد وزير وزارة الصحة في فى من على عن إلى الى مع بين و أن ان بعد قبل خلال صور فيديو").split(" "));
const memo = (make) => { const kept = new Map(); return (text) => kept.get(text) ?? (kept.set(text, make(text)), kept.get(text)); };
const headlineWords = memo((t) => new Set(normalize(t).split(" ").map((w) => w.replace(/^(?:وال|بال|لل|ال)(?=[\p{L}\p{N}]{3})/u, "")).filter((w) => !COMMON.has(w) && w.length > 1)));
const shingles = memo((t) => { const w = normalize(t).split(" "); return new Set(w.slice(0, Math.max(0, w.length - 4)).map((_, i) => w.slice(i, i + 5).join(" "))); });
const shared = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n; };
export function sameStory(a, b, text = 0.5) {
  if (!a.publishedAt || !b.publishedAt || Math.abs(a.publishedAt - b.publishedAt) > 3 * 864e5) return false;
  const x = headlineWords(a.headline), y = headlineWords(b.headline), n = shared(x, y);
  if (n >= 4 && n / (x.size + y.size - n) >= 0.5) return true;
  const s = shingles(a.excerpt ?? ""), t = shingles(b.excerpt ?? ""), least = Math.min(s.size, t.size);
  return least >= 5 && shared(s, t) / least >= text;
}
export function isRepeat(a, b) {
  if (a.sourceName !== b.sourceName || !a.publishedAt || !b.publishedAt || iso(a.publishedAt) !== iso(b.publishedAt)) return false;
  if (normalize(a.headline) === normalize(b.headline)) return true;
  const x = headlineWords(a.headline), y = headlineWords(b.headline);
  return x.size > 0 && y.size > 0 && shared(x, y) / Math.min(x.size, y.size) > 0.5 && sameStory(a, b, 0.8);
}

/** For news this phone found itself: the id of the same news in a file from another device, however its address is written. */
export async function betterCopies(here, others) {
  const full = others.filter((a) => a.url && !a.id.startsWith(LOCAL)), keys = new Map(), better = new Map();
  for (const a of full) keys.set(await newsKey(a.url), a.id);
  for (const a of here) if (a.id.startsWith(LOCAL)) {
    const same = keys.get(await newsKey(a.url)) ?? full.find((b) => host(a.url) === host(b.url) && isRepeat({ ...a, sourceName: b.sourceName }, b))?.id;
    if (same) better.set(a.id, same);
  }
  return better;
}

// ---- From a clipping to an article.
const LINK_ONLY = ["ahram.org.eg", "elwatannews.com", "dostor.org", "albawabhnews.com", "alarabiya.net", "alwafd.news", "elfagr.org", "tahiamasr.com", "rosaelyoussef.com", "mobtada.com"];
const TRACKING = /^(utm_.*|fbclid|gclid|igshid|mibextid|ref|refsrc|rdid|share_url|__.*)$/i;
const sha256 = async (text) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const host = (url) => url.replace(/^.*?:\/\//, "").split(/[/?#]/)[0].toLowerCase().replace(/^(www|m|mobile|web|amp|mbasic)\./, "");
/** The same news gives the same key: mobile or desktop address, tracking parameters, encoded or plain Arabic. */
export async function newsKey(url) {
  const site = host(url), rest = url.replace(/^.*?:\/\//, "").replace(/^[^/?#]*/, ""), cut = rest.indexOf("#");
  const address = cut < 0 ? rest : rest.slice(0, cut), post = site === "facebook.com" && cut >= 0 ? rest.slice(cut + 1) : "";
  const mark = address.indexOf("?"), path = (mark < 0 ? address : address.slice(0, mark)).replace(/\/+$/, "");
  const query = (mark < 0 ? "" : address.slice(mark + 1)).split("&").filter((p) => p && !TRACKING.test(p.split("=")[0])).sort().join("&");
  const plain = (t) => { try { return decodeURIComponent(t); } catch { return t; } };
  return (await sha256(`${site}${plain(path)}?${plain(query)}#${post}`)).slice(0, 20);
}
/** Midnight in Cairo, in summer or winter time. */
const cairoDay = (date) => [3, 2].map((h) => Date.parse(date) - h * 36e5).find((ms) => iso(ms) === date);

async function article(c, names) {
  let url = c.url, headline = shorten(c.headline, 500);
  const post = c.kind === "facebook";
  if (post) {
    // Posts from personal accounts are left out, also when the file lists them.
    if (!c.source.includes("صفحة معهد ناصر الرسمية") || !c.text.trim()) return null;
    // The posts have no link of their own. The address opens the page; its ending keeps them apart.
    url = `https://www.facebook.com/nasserinstitute#list-${c.published}-${(await sha256(normalize(c.text))).slice(0, 32)}`;
    headline = shorten(sentences(c.text)[0], 160);
  } else if (!/^https?:\/\/[^/\s]+\.[^/\s]+/.test(url) || headline.length < 3) return null;
  const site = host(url);
  if (!post && !names.has(site)) names.set(site, c.source);
  const sourceName = post ? "صفحة معهد ناصر على فيسبوك" : names.get(site);
  let verdict = assess(post ? "" : headline, c.text, c.published);
  // A person listed it, so a person decides.
  if (!verdict || verdict.verification === "excluded") verdict = { confidence: 50, mentionType: "ambiguous", verification: "review", passages: c.text ? [c.text] : [] };
  const linkOnly = LINK_ONLY.some((d) => site === d || site.endsWith(`.${d}`));
  const excerpt = (!linkOnly && shorten(verdict.passages.join(" … "), 600)) || null, bodyText = post ? c.text : null;
  return { id: LOCAL + await newsKey(url), sourceName, origin: "shared", url, headline, author: null, publishedAt: cairoDay(c.published),
    dateOnly: true, discoveredAt: Date.now(), excerpt, bodyText, imageUrl: null, archiveLevel: bodyText ? "full" : excerpt ? "partial" : "metadata",
    verification: verdict.verification, confidence: verdict.confidence, mentionType: verdict.mentionType, category: classify(headline), storyId: null,
    searchText: normalize(`${headline} ${bodyText ?? excerpt ?? ""} ${sourceName}`), removedByServer: false };
}

/** Stores what is new, together with the mark that the file was read. */
export async function add(clippings, [mark, version] = []) {
  const here = await all("articles"), seen = new Set((await get("meta", "folder_seen")) ?? []);
  const have = new Set(seen), votes = new Map();
  for (const a of here) if (a.url) {
    have.add(await newsKey(a.url));
    const site = votes.get(host(a.url)) ?? votes.set(host(a.url), new Map()).get(host(a.url));
    site.set(a.sourceName, (site.get(a.sourceName) ?? 0) + 1);
  }
  const names = new Map([...votes].map(([site, v]) => [site, [...v].sort((a, b) => b[1] - a[1])[0][0]]));
  const byKey = new Map(), pictures = new Map();
  for (const a of here) if (a.url) byKey.set(await newsKey(a.url), a);
  const list_ = [...here], changed = new Map();
  let added = 0;
  for (const c of clippings) {
    const a = await article(c, names), key = a?.id.slice(LOCAL.length);
    // Seen before: it may also be something that the user deleted since then.
    if (!a) continue;
    if (have.has(key)) {
      const old = byKey.get(key);
      if (old && c.picture && !old.imageUrl) { old.imageUrl = FOLDER_PICTURE + key; changed.set(old.id, old); }
      if (old?.imageUrl === FOLDER_PICTURE + key && c.picture) pictures.set(key, c.picture);
      continue;
    }
    have.add(key);
    seen.add(key);
    if (list_.some((x) => isRepeat(x, a))) continue;
    if (c.picture) { a.imageUrl = FOLDER_PICTURE + key; pictures.set(key, c.picture); }
    const group = [...list_.filter((x) => sameStory(x, a)), a];
    if (group.length > 1) {
      const joined = new Set(group.map((x) => x.storyId).filter(Boolean)), story = [...joined].sort()[0] ?? crypto.randomUUID();
      for (const x of list_) if (group.includes(x) || joined.has(x.storyId)) { x.storyId = story; changed.set(x.id, x); }
      a.storyId = story;
    }
    list_.push(a);
    changed.set(a.id, a);
    added++;
  }
  await transact(["articles", "meta"], (s) => {
    for (const a of changed.values()) s("articles").put(a);
    for (const [key, jpeg] of pictures) s("meta").put(jpeg, `picture:${key}`);
    s("meta").put([...seen], "folder_seen");
    if (mark) s("meta").put(version, mark);
  });
  return added;
}
