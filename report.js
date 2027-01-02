/** Offline exports: Arabic PDF report, spreadsheet, and the encrypted backup shared with the Android app. */
import { ALONE, categoryName, day, get, groupBy, iso, normalize, storyOf, transact, all } from "./core.js";

const W = 595, H = 842, M = 40, SCALE = 2;
const INK = "#1c2733", SOFT = "#5a6875", NAVY = "#0b1f3a", BLUE = "#1f5fa8";

/** The browser shapes the Arabic on a canvas; each page goes into the PDF as a picture with live links. */
export async function pdf(title, period, articles, progress = () => {}) {
  await Promise.all([400, 700].map((w) => document.fonts.load(`${w} 20px Cairo`, "ع")));
  const logo = new Image();
  logo.src = "icon-512.png";
  await logo.decode().catch(() => {});
  const pages = [];
  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE; canvas.height = H * SCALE;
  const c = canvas.getContext("2d", { alpha: false });
  let y = M, links = [];

  const font = (size, weight = 400) => { c.font = `${weight} ${size}px Cairo`; };
  function start() {
    c.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    c.fillStyle = "#fff"; c.fillRect(0, 0, W, H);
    c.direction = "rtl"; c.textAlign = "right"; c.textBaseline = "alphabetic";
    y = M; links = [];
  }
  async function finish() {
    font(8.5); c.fillStyle = SOFT; c.textAlign = "center"; c.direction = "rtl";
    c.fillText(`المشوار · ${pages.length + 1}`, W / 2, H - 20);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.86));
    pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), links });
    progress(pages.length);
  }
  const room = async (height) => { if (y + height > H - M && y > M) { await finish(); start(); } };
  function wrap(text, width) {
    const lines = [];
    let line = "";
    for (let word of text.split(/\s+/)) {
      while (word) {
        const longer = line ? `${line} ${word}` : word;
        if (c.measureText(longer).width <= width) { line = longer; word = ""; }
        else if (line) { lines.push(line); line = ""; }
        else {  // one word wider than the page, such as an address
          let n = word.length;
          while (n > 1 && c.measureText(word.slice(0, n)).width > width) n--;
          lines.push(word.slice(0, n)); word = word.slice(n);
        }
      }
    }
    return line ? [...lines, line] : lines;
  }
  async function text(value, { size = 10, weight = 400, color = INK, before = 0, url } = {}) {
    y += before;
    const line = size * 1.75;
    const set = () => { font(size, weight); c.fillStyle = color; c.textAlign = "right"; c.direction = url ? "ltr" : "rtl"; };
    set();
    for (const row of wrap(value, W - 2 * M)) {
      await room(line);
      set();
      c.fillText(row, W - M, y + size * 1.25);
      if (url) { const w = c.measureText(row).width; links.push({ url, box: [W - M - w, H - y - line, W - M, H - y] }); }
      y += line;
    }
  }
  async function bars(heading, list) {
    await room(60);
    await text(heading, { size: 14, weight: 700, color: NAVY, before: 10 });
    const top = Math.max(...list.map((x) => x[1]));
    for (const [name, n] of list) {
      await room(17);
      font(10); c.fillStyle = INK; c.textAlign = "right"; c.direction = "rtl"; c.fillText(name, W - M, y + 12, 152);  // a long name gets narrower, not under the bar
      const right = W - M - 160, length = ((W - 2 * M - 195) * n) / top;
      c.fillStyle = BLUE; c.fillRect(right - length, y + 5, length, 8);
      c.fillStyle = INK; c.fillText(String(n), right - length - 6, y + 12.5);
      y += 17;
    }
  }

  start();
  c.fillStyle = NAVY; c.fillRect(0, 0, W, 104); c.fillStyle = "#c9a24b"; c.fillRect(0, 104, W, 3);
  if (logo.naturalWidth) c.drawImage(logo, W - M - 76, 14, 76, 76);
  c.fillStyle = "#fff"; font(18, 700); c.fillText(title, W - M - 90, 48);
  c.fillStyle = "#d5deea"; font(10.5); c.fillText(period, W - M - 90, 74);
  y = 126;
  const stories = [...groupBy(articles, storyOf).values()];
  const cell = (W - 2 * M - 20) / 3;
  [["أخبار مختلفة", stories.length], ["مواد منشورة", articles.length], ["مصادر", new Set(articles.map((a) => a.sourceName)).size]]
    .forEach(([label, n], i) => {
      const right = W - M - i * (cell + 10);
      c.fillStyle = "#eef3f8"; c.fillRect(right - cell, y, cell, 56);
      c.fillStyle = NAVY; font(19, 700); c.fillText(String(n), right - 10, y + 26);
      c.fillStyle = SOFT; font(8.5); c.fillText(label, right - 10, y + 45);
    });
  y += 62;
  await bars("المواد حسب المصدر", tally(articles, (a) => a.sourceName));
  await bars("المواد حسب التصنيف", tally(articles, (a) => categoryName(a.category)));
  await room(60);
  await text("الأخبار", { size: 14, weight: 700, color: NAVY, before: 14 });
  const line = (a) => [a.publishedAt && day(a.publishedAt), a.sourceName].filter(Boolean).join(" · ");
  for (const [main, ...others] of stories) {
    y += 8;
    await room(70);
    c.fillStyle = "#d9e1e7"; c.fillRect(M, y, W - 2 * M, 0.7);
    await text(`${line(main)} · ${categoryName(main.category)}`, { size: 8.5, color: SOFT, before: 5 });
    await text(main.headline, { size: 11, weight: 700, color: NAVY });
    if (main.excerpt) await text(main.excerpt);
    if (main.url) await text(readable(main.url), { size: 7.5, color: BLUE, url: main.url });
    for (const a of others) {
      await text(`نُشر أيضًا: ${line(a)}`, { size: 8.5, color: SOFT, before: 3 });
      if (a.url) await text(readable(a.url), { size: 7.5, color: BLUE, url: a.url });
    }
  }
  await text("يعتمد هذا التقرير على الأخبار الموجودة على الجهاز وقت إنشائه، ولا يعني أنها كل ما نُشر.",
    { size: 8.5, color: SOFT, before: 14 });
  await finish();
  return build(pages);
}

export const tally = (list, key) => [...groupBy(list, key)].map(([k, v]) => [k, v.length]).sort((a, b) => b[1] - a[1]);
function readable(url) { try { return decodeURI(url); } catch { return url; } }

function build(pages) {
  const encoder = new TextEncoder();
  const parts = [], offsets = [0];
  let size = 0;
  const push = (x) => { const b = typeof x === "string" ? encoder.encode(x) : x; parts.push(b); size += b.length; };
  const object = (n, ...body) => { offsets[n] = size; push(`${n} 0 obj\n`); body.forEach(push); push("\nendobj\n"); };
  push("%PDF-1.4\n%\u00e2\u00e3\n");
  const id = (i) => 3 + i * 3;
  object(1, "<< /Type /Catalog /Pages 2 0 R /Lang (ar) /ViewerPreferences << /Direction /R2L >> >>");
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${id(i)} 0 R`).join(" ")}] >>`);
  pages.forEach((page, i) => {
    const n = id(i), draw = `q ${W} 0 0 ${H} 0 0 cm /P Do Q`;
    const notes = page.links.filter((l) => URL.canParse?.(l.url) ?? /^https?:\/\/[\w.-]+(?:[/?#]|$)/.test(l.url)).map((l) => `<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [${l.box.map((v) => v.toFixed(1)).join(" ")}]`
      + ` /A << /S /URI /URI (${new URL(l.url).href.replace(/[\\()]/g, "\\$&")}) >> >>`).join(" ");
    object(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /P ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R /Annots [${notes}] >>`);
    object(n + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    object(n + 2, `<< /Type /XObject /Subtype /Image /Width ${W * SCALE} /Height ${H * SCALE} /ColorSpace /DeviceRGB /BitsPerComponent 8`
      + ` /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`, page.jpeg, "\nendstream");
  });
  const xref = size;
  push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`
    + offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
    + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: "application/pdf" });
}

export function csv(articles) {
  const cell = (v) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`;  // never a formula in Excel
  const rows = [["التاريخ", "المصدر", "العنوان", "التصنيف", "الرابط", "المقتطف"],
    ...articles.map((a) => [a.publishedAt ? iso(a.publishedAt) : "", a.sourceName, a.headline, categoryName(a.category), a.url ?? "", a.excerpt ?? ""])];
  return new Blob(["\uFEFF" + rows.map((r) => r.map(cell).join(",") + "\r\n").join("")], { type: "text/csv" });
}

// ---- Backup: "MSHWR", version, salt(16), iv(12), then gzip JSON under AES-256-GCM. Same as Backup.kt.
const MAGIC = new TextEncoder().encode("MSHWR"), HEADER = 34;
async function key(password, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 310000 }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
const through = (bytes, stream) => new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();

export async function backup(password) {
  const body = JSON.stringify({ articles: await all("articles"), annotations: await all("annotations"),
    shares: await all("shares"), preferences: (await get("meta", "android_preferences")) ?? {} });
  const header = new Uint8Array(HEADER);
  header.set(MAGIC); header[5] = 1;
  crypto.getRandomValues(header.subarray(6));
  const zipped = await through(new TextEncoder().encode(body), new CompressionStream("gzip"));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: header.subarray(22), additionalData: header },
    await key(password, header.subarray(6, 22)), zipped);
  return new Blob([header, sealed], { type: "application/octet-stream" });
}

/** Adds what is missing; never replaces a newer note or deletes anything. */
export async function restore(file, password) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length <= HEADER || MAGIC.some((b, i) => bytes[i] !== b)) throw new Error("هذا الملف ليس نسخة احتياطية من المشوار");
  if (bytes[5] > 1) throw new Error("أُنشئت النسخة بإصدار أحدث. حدّث البرنامج أولًا.");
  const header = bytes.slice(0, HEADER);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: header.subarray(22), additionalData: header },
      await key(password, header.subarray(6, 22)), bytes.slice(HEADER));
  } catch { throw new Error("كلمة المرور غير صحيحة، أو الملف تالف"); }
  const saved = JSON.parse(new TextDecoder().decode(await through(plain, new DecompressionStream("gzip"))));
  // On the iPhone copy, what it found in the folder gives way to the same news with its picture.
  const better = ALONE ? await (await import("./folder.js")).betterCopies(await all("articles"), saved.articles) : new Map();
  await transact(["articles", "annotations", "shares", "meta"], async (s, wait) => {
    const have = await wait(s("articles").getAll());
    if (better.size) {
      const noted = new Map((await wait(s("annotations").getAll())).map((n) => [n.articleId, n]));
      for (const [i, a] of [...have.entries()].reverse()) if (better.has(a.id)) {
        const id = better.get(a.id), note = noted.get(a.id);
        s("articles").delete(a.id);
        have.splice(i, 1);
        if (note) { s("annotations").delete(a.id); if (!noted.has(id)) s("annotations").put({ ...note, articleId: id }); }
      }
    }
    const ids = new Set(have.map((a) => a.id)), urls = new Set(have.map((a) => a.url).filter(Boolean));
    for (const a of saved.articles) if (!ids.has(a.id) && !urls.has(a.url))
      s("articles").put({ ...a, searchText: a.searchText || normalize(a.headline) });
    if (ALONE) {  // without a server, the phone that made the file also groups the reports of one story
      const stories = new Map(saved.articles.map((a) => [a.id, a.storyId]));
      for (const a of have) if (stories.has(a.id) && stories.get(a.id) !== a.storyId) s("articles").put({ ...a, storyId: stories.get(a.id) });
    }
    const notes = new Map((await wait(s("annotations").getAll())).map((n) => [n.articleId, n]));
    for (const n of saved.annotations) if ((notes.get(n.articleId)?.updatedAt ?? -1) < n.updatedAt) s("annotations").put(n);
    const pending = new Set((await wait(s("shares").getAll())).map((x) => x.url));
    for (const { url, text, createdAt } of saved.shares) if (!pending.has(url)) s("shares").add({ url, text, createdAt, error: null });
    s("meta").put(saved.preferences, "android_preferences");
  });
}
export const counts = (articles) => `الأخبار: ${groupBy(articles, storyOf).size} · المواد المنشورة: ${articles.length}`;
