/** Shared parts: page building, dates, Arabic search spelling, local database, server and sync. */

/** The iPhone copy without a server (made by make_iphone.py): its news comes from a file of the Android app. */
/** Starts the picture address of news from the folder; the rest is the key of the stored picture. */
export const FOLDER_PICTURE = "folder:";
export const ALONE = Boolean(document.querySelector('meta[name="edition"][content="alone"]'));

// ---- Page building. Text is always inserted as text, never as HTML: headlines come from other sites.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key in el && typeof value !== "string") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

let toastTimer;
export function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("on"), 4500);
}

/** A dialog with a form. `submit` runs on the main button; the dialog stays open if it throws. */
export function ask(title, fields, button, submit, { danger = false } = {}) {
  const error = h("p", { class: "error", role: "alert", hidden: true });
  const ok = h("button", { class: danger ? "danger" : "main", type: "submit" }, button);
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    ok.disabled = true;
    try {
      await submit(new FormData(form));
      box.close();
    } catch (err) {
      error.textContent = errorText(err);
      error.hidden = false;
    }
    ok.disabled = false;
  } }, h("h2", {}, title), fields, error,
  h("div", { class: "row" }, ok, h("button", { type: "button", onclick: () => box.close() }, "إلغاء")));
  const box = h("dialog", { onclose: () => box.remove() }, form);
  document.body.append(box);
  box.showModal();
  return box;
}

export const field = (label, control) => h("label", {}, label, control);
export const select = (props, options, value) => {
  const el = h("select", props, options.map(([v, text]) => h("option", { value: String(v) }, text)));
  el.value = String(value ?? options[0]?.[0] ?? "");
  return el;
};

/** Arabic counting: مادة واحدة، مادتان، 3 مواد، 11 مادة. */
export function count(n, one, two, few, many) {
  const last = n % 100;
  return n === 1 ? one : n === 2 ? two : last >= 3 && last <= 10 ? `${n} ${few}` : `${n} ${many}`;
}

// ---- Dates, always in Cairo time.
const ZONE = "Africa/Cairo";
const dayFormat = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { dateStyle: "long", timeZone: ZONE });
const timeFormat = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { dateStyle: "long", timeStyle: "short", timeZone: ZONE });
const isoFormat = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
export const day = (ms) => dayFormat.format(ms);
export const dayTime = (ms) => timeFormat.format(ms);
/** yyyy-mm-dd in Cairo; dates in this form are compared as text. */
export const iso = (ms) => isoFormat.format(ms);
export const isoShift = (date, days) => new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);
export const isoDay = (date) => day(Date.parse(`${date}T12:00:00Z`));

// ---- The same spelling rules as normalize() in text.py and Arabic.kt.
const LETTERS = { "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ة": "ه", "ؤ": "و", "ئ": "ي" };
export function normalize(text) {
  return text.normalize("NFKC").replace(/[\u0640\p{M}]/gu, "")
    .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x6f0)
    .replace(/[أإآٱىةؤئ]/g, (c) => LETTERS[c]).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export const CATEGORIES = {
  statement: "تصريحات ولقاءات", appointment: "تعيين وتكليف", award: "جوائز وتكريم", conference: "مؤتمرات وفعاليات",
  cooperation: "وفود وتعاون", visit: "زيارات وجولات", development: "تطوير ومشروعات", medical: "إنجازات وحالات طبية",
  general: "أخبار عامة",
};
export const categoryName = (key) => CATEGORIES[key] ?? CATEGORIES.general;

// ---- Local database.
const wait = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
let opened;
function database() {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("almeshwar", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("articles", { keyPath: "id" });
      db.createObjectStore("annotations", { keyPath: "articleId" });
      db.createObjectStore("shares", { keyPath: "id", autoIncrement: true });
      db.createObjectStore("meta");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { opened = undefined; reject(request.error); };
  });
  return opened;
}
/** Runs `work` in one transaction: all of it is saved, or none. */
export async function transact(stores, work) {
  const tx = (await database()).transaction(stores, "readwrite");
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("storage"));
  });
  let result;
  try { result = await work((name) => tx.objectStore(name), wait); } catch (e) { try { tx.abort(); } catch { /* already over */ } done.catch(() => {}); throw e; }
  await done;
  return result;
}
export const all = async (store) => wait((await database()).transaction(store).objectStore(store).getAll());
export const get = async (store, key) => wait((await database()).transaction(store).objectStore(store).get(key));
export const setMeta = (key, value) => transact(["meta"], (s) => { s("meta").put(value, key); });

/** The whole archive in memory; a few thousand short records at most. */
export const data = { articles: [], notes: new Map(), shares: [], lastSync: null, stories: new Map() };
export const visible = (a) => a.verification === "confirmed" || a.verification === "review";
export async function reload() {
  const [articles, notes, shares, lastSync] = await Promise.all(
    [all("articles"), all("annotations"), all("shares"), get("meta", "last_sync")]);
  data.articles = articles.filter(visible).sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0) || (a.id < b.id ? -1 : 1));
  data.notes = new Map(notes.map((n) => [n.articleId, n]));
  data.shares = shares;
  data.lastSync = lastSync ?? null;
  data.stories = Map.groupBy ? Map.groupBy(data.articles, storyOf) : groupBy(data.articles, storyOf);
}
export const storyOf = (a) => a.storyId ?? a.id;
export function groupBy(list, key) {
  const map = new Map();
  for (const x of list) { const k = key(x); if (map.has(k)) map.get(k).push(x); else map.set(k, [x]); }
  return map;
}

/** Same record shape as the Android app, so a backup moves between the two. */
export function toLocal(a) {
  let host = "—";
  try { host = new URL(a.original_url).host.replace(/^www\./, ""); } catch { /* no address */ }
  const sourceName = a.source_name ?? host;
  return {
    id: a.id, sourceName, origin: a.origin, url: a.original_url, headline: a.headline.trim(), author: a.author,
    publishedAt: a.published_at ? Date.parse(a.published_at) : null, dateOnly: a.published_date_only,
    discoveredAt: Date.parse(a.discovered_at), excerpt: a.excerpt, bodyText: a.body_text ?? null, imageUrl: a.image_url,
    archiveLevel: a.archive_level, verification: a.verification, confidence: a.confidence, mentionType: a.mention_type,
    category: a.category, storyId: a.story_id,
    searchText: normalize(`${a.headline} ${a.body_text ?? a.excerpt ?? ""} ${sourceName}`), removedByServer: false,
  };
}

export async function annotate(articleId, change) {
  await transact(["annotations"], async (s, wait_) => {
    const old = await wait_(s("annotations").get(articleId));
    const next = { articleId, saved: false, note: "", tags: "", ...old, ...change };
    if (!next.saved && !next.note.trim() && !next.tags.trim()) s("annotations").delete(articleId);
    else s("annotations").put({ ...next, searchText: normalize(`${next.note} ${next.tags}`), updatedAt: Date.now() });
  });
  await reload();
}

// ---- Server.
export class HttpError extends Error { constructor(status, detail) { super(`HTTP ${status}`); this.status = status; this.detail = detail; } }
export class SignedOut extends Error {}

export function errorText(e) {
  if (e instanceof SignedOut) return "انتهت جلسة الدخول. سجّل الدخول مرة أخرى.";
  if (e instanceof HttpError) {
    const known = { 401: "اسم المستخدم أو كلمة المرور غير صحيحة", 403: "حسابك لا يملك هذه الصلاحية", 404: "العنصر غير موجود",
      409: "الطلب يتعارض مع بيانات موجودة", 413: "الملف أكبر من المسموح", 422: "البيانات غير مقبولة",
      429: "محاولات كثيرة. انتظر 15 دقيقة ثم حاول مرة أخرى." };
    const detail = typeof e.detail === "string" ? e.detail : Array.isArray(e.detail)
      ? e.detail.map((d) => `${d.field ?? d.loc?.slice(1).join(".") ?? ""}: ${d.error ?? d.msg ?? ""}`).join("، ") : "";
    return (known[e.status] ?? `خطأ في الخادم (${e.status})`) + (detail && e.status !== 401 && e.status !== 429 ? ` — ${detail}` : "");
  }
  if (e instanceof TypeError) return "تعذر الوصول إلى الخادم. تأكد من الإنترنت ثم حاول مرة أخرى.";
  return e.message || "حدث خطأ غير متوقع";
}

let access = null;
export const session = {
  get token() { return localStorage.getItem("token"); },
  get user() { return JSON.parse(localStorage.getItem("user") ?? "null"); },
  get signedIn() { return Boolean(this.token); },
  can(...roles) { return this.signedIn && roles.includes(this.user?.role); },
};

async function call(path, { method = "GET", body, token } = {}) {
  const upload = body instanceof FormData;
  const response = await fetch(`api${path}`, {
    method, cache: "no-store", credentials: "omit",
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && !upload && { "Content-Type": "application/json" }) },
    body: upload ? body : body && JSON.stringify(body),
  });
  if (!response.ok) throw new HttpError(response.status, (await response.json().catch(() => ({}))).detail);
  return response.status === 204 ? null : response.json();
}

/** The refresh token works once, so only one tab at a time may use it. */
function refresh(expired) {
  const run = async () => {
    if (access && access !== expired) return access;
    const old = session.token;
    if (!old) throw new SignedOut();
    try {
      const t = await call("/auth/refresh", { method: "POST", body: { refresh_token: old } });
      localStorage.setItem("token", t.refresh_token);
      return (access = t.access_token);
    } catch (e) {
      if (e.status !== 401) throw e;
      access = null;
      if (localStorage.getItem("token") === old) localStorage.removeItem("token");
      throw new SignedOut();
    }
  };
  return navigator.locks ? navigator.locks.request("refresh", run) : run();
}

export async function api(path, options = {}) {
  const token = access ?? await refresh(null);
  try {
    return await call(path, { ...options, token });
  } catch (e) {
    if (e.status !== 401) throw e;
    return call(path, { ...options, token: await refresh(token) });
  }
}
export const post = (path, body = undefined) => api(path, { method: "POST", body });
export const patch = (path, body) => api(path, { method: "PATCH", body });

export async function signIn(username, password) {
  const t = await call("/auth/login", { method: "POST", body: { username, password } });
  access = t.access_token;
  localStorage.setItem("token", t.refresh_token);
  localStorage.setItem("user", JSON.stringify(await api("/auth/me")));
  navigator.storage?.persist?.();  // asks the phone not to clear the archive
}
export async function signOut() {
  const token = session.token;
  access = null;
  localStorage.removeItem("token");
  localStorage.removeItem("user");
  if (token) await call("/auth/logout", { method: "POST", body: { refresh_token: token } }).catch(() => {});
}

// ---- Sync. Each page and its position are saved together, so it resumes after an interruption.
let syncing = null;
export const isSyncing = () => syncing !== null;
export function sync() {
  syncing ??= (async () => {
    try {
      await sendShares();
      for (let more = true; more;) {
        const page = await api(`/sync?after=${(await get("meta", "cursor")) ?? 0}`);
        await save(page);
        more = page.more;
      }
      await setMeta("last_sync", Date.now());
      const me = await api("/auth/me");  // the administrator may have changed this account's role
      localStorage.setItem("user", JSON.stringify(me));
      await reload();
    } finally { syncing = null; }
  })();
  return syncing;
}

async function save(page) {
  const items = page.items.map(toLocal);
  await transact(["articles", "annotations", "meta"], async (s, wait_) => {
    const byUrl = new Map((await wait_(s("articles").getAll())).filter((a) => a.url).map((a) => [a.url, a.id]));
    const noted = new Map((await wait_(s("annotations").getAll())).map((n) => [n.articleId, n]));
    for (const a of items) {
      const old = a.url && byUrl.get(a.url);
      if (old && old !== a.id) {  // the same link from a rebuilt server: keep one copy and the notes
        if (noted.has(old)) {
          if (!noted.has(a.id)) s("annotations").put({ ...noted.get(old), articleId: a.id });
          s("annotations").delete(old);
        }
        s("articles").delete(old);
      }
      s("articles").put(a);
    }
    for (const id of page.removed) {
      if (!noted.has(id)) { s("articles").delete(id); continue; }
      const kept = await wait_(s("articles").get(id));  // saved by the user, so it stays
      if (kept) s("articles").put({ ...kept, removedByServer: true });
    }
    s("meta").put(page.next, "cursor");
  });
}

async function sendShares() {
  for (const share of await all("shares")) {
    try {
      await post("/shares", { url: share.url, text: share.text.slice(0, 50000) });
    } catch (e) {
      if (!(e instanceof HttpError) || e.status >= 500 || e.status === 429) throw e;
      if (e.status !== 409) {
        await transact(["shares"], (s) => { s("shares").put({ ...share, error: errorText(e) }); });
        continue;
      }
    }
    await transact(["shares"], (s) => { s("shares").delete(share.id); });
  }
}

export async function addShare(url, text) {
  if ((await all("shares")).some((s) => s.url === url)) return;
  await transact(["shares"], (s) => { s("shares").add({ url, text, createdAt: Date.now(), error: null }); });
  await reload();
}

/** Offers the file to the phone's share sheet, or downloads it. */
export async function deliver(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) {
      if (e.name === "AbortError") return;  // closed by the user
    }
  }
  const url = URL.createObjectURL(blob);
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
