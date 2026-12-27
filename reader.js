/** Reads a year file of the news folder, in the background. The same engine and rules as the server's clippings.py. */
import { init } from "./pdfium/pdfium.js";

const MONTHS = "يناير فبراير مارس أبريل مايو يونيو يوليو أغسطس سبتمبر أكتوبر نوفمبر ديسمبر".split(" ");
const MAX_PAGES = 3000, BODY_SIZE = 9.5, WORD_GAP = 0.1, PICTURE_HEIGHT = 40;
const MARKER = /^(ARTID|FBPOST|FBAPPX|APPXDIV|FBDIV)\w*$/;  // a hidden marker before every article
const KINDS = { ARTID: "article", FBPOST: "facebook" };
const MONTH = `(?<month>${MONTHS.join("|")})`;
const BYLINES = [new RegExp(`^(?<source>.{2,120}?) \\| (?<day>\\d{1,2}) ${MONTH} (?<year>20\\d\\d)$`),
  new RegExp(`^(?<day>\\d{1,2}) \\| (?<source>[A-Za-z].{1,119}?) ${MONTH} (?<year>20\\d\\d)$`)];
const REVERSED = { "هللا": "الله", "نس": "سن", "نص": "صن", "ئش": "شئ", "...": "…" };
const LTR = /^[A-Za-z0-9٠-٩]/;
const LTR_RUN = /[A-Za-z0-9٠-٩][A-Za-z0-9٠-٩ .,:/%_\-@&+'#]*[A-Za-z]|[0-9٠-٩]+(?:[.,:/٫٬][0-9٠-٩]+)*/g;
const reverse = (s) => [...s].reverse().join("");
const blank = (s) => /^\s*$/.test(s);
const squeeze = (s) => s.replace(/\s+/g, " ").trim();

function lineText({ glyphs, size }) {
  if (!glyphs.some((g) => /[\u0600-\u06ff\ufb50-\ufeff]/.test(g.text)))
    return squeeze([...glyphs].sort((a, b) => a.left - b.left).map((g) => g.text).join(""));
  let out = "", previous = null;
  // A space counts only where the letters stand apart: vowel marks bring spaces that lie on a word.
  for (const g of glyphs.filter((x) => !blank(x.text)).sort((a, b) => b.right - a.right)) {
    if (previous && previous.left - g.right > WORD_GAP * size) out += " ";
    out += LTR.test(g.text) ? reverse(g.text) : g.text;
    previous = g;
  }
  return squeeze(out.normalize("NFKC")).replace(LTR_RUN, reverse).replaceAll("هئن", "هنئ");
}

let engine;
const start = () => (engine ??= (async () => {
  const response = await fetch(new URL("./pdfium/pdfium.wasm", import.meta.url));
  if (!response.ok) throw new TypeError("offline");
  const pdf = await init({ wasmBinary: await response.arrayBuffer() });
  pdf.PDFiumExt_Init();
  return pdf;
})().catch((e) => { engine = undefined; throw e; }));

function pageLines(pdf, page, at) {
  const heap = pdf.pdfium, text = pdf.FPDFText_LoadPage(page), lines = [];
  const float = (p) => heap.getValue(p, "float"), double = (p) => heap.getValue(p, "double");
  let box = "";
  for (let i = 0, n = pdf.FPDFText_CountChars(text); i < n; i++) {
    const char = String.fromCodePoint(pdf.FPDFText_GetUnicode(text, i));
    if (pdf.FPDFText_IsGenerated(text, i) === 1 || (char !== " " && /[\p{C}\p{Z}\p{Mn}]/u.test(char))) continue;
    pdf.FPDFText_GetLooseCharBox(text, i, at);  // FS_RECTF: left, top, right, bottom
    const left = float(at), right = float(at + 8);
    pdf.FPDFText_GetCharOrigin(text, i, at + 16, at + 24);
    const y = double(at + 24), size = pdf.FPDFText_GetFontSize(text, i), here = `${left} ${right} ${y}`;
    const last = lines.at(-1)?.glyphs.at(-1);
    if (here === box && char !== " ") { if (last) last.text += char; continue; }  // letters drawn as one shape
    box = here;
    const index = lines.findLastIndex((l) => Math.abs(l.y - y) <= 0.35 * Math.min(size, l.size));
    const line = index < 0 ? { y, size, glyphs: [] } : lines.splice(index, 1)[0];
    lines.push(line);
    line.size = Math.max(line.size, size);
    line.glyphs.push({ text: char, left, right });
  }
  pdf.FPDFText_ClosePage(text);
  for (const l of lines) for (const g of l.glyphs) g.text = Object.hasOwn(REVERSED, g.text) ? REVERSED[g.text] : g.text;
  return lines.filter((l) => l.glyphs.some((g) => !blank(g.text))).sort((a, b) => b.y - a.y);
}

function pageLinks(pdf, document, page, at) {
  const heap = pdf.pdfium, found = [];
  heap.setValue(at, 0, "i32");
  while (pdf.FPDFLink_Enumerate(page, at, at + 4)) {
    const link = heap.getValue(at + 4, "i32"), action = pdf.FPDFLink_GetAction(link);
    const length = action ? pdf.FPDFAction_GetURIPath(document, action, 0, 0) : 0;
    if (!length || !pdf.FPDFLink_GetAnnotRect(link, at + 8)) continue;
    const buffer = pdf.pdfium.wasmExports.malloc(length);
    pdf.FPDFAction_GetURIPath(document, action, buffer, length);
    const url = heap.UTF8ToString(buffer);
    pdf.pdfium.wasmExports.free(buffer);
    if (/^https?:\/\//.test(url)) found.push([heap.getValue(at + 12, "float"), url]);
  }
  return found;
}

/** The photographs of a page. The low, wide pictures are running titles. */
function pagePictures(pdf, page, at) {
  const heap = pdf.pdfium, { malloc, free } = heap.wasmExports, float = (p) => heap.getValue(p, "float"), found = [];
  const text = (length, fill) => { const p = malloc(length || 1); fill(p, length); const s = heap.UTF8ToString(p); free(p); return s; };
  for (let i = 0, n = pdf.FPDFPage_CountObjects(page); i < n; i++) {
    const object = pdf.FPDFPage_GetObject(page, i);
    if (pdf.FPDFPageObj_GetType(object) !== 3 || !pdf.FPDFPageObj_GetBounds(object, at, at + 4, at + 8, at + 12)) continue;
    const bottom = float(at + 4), top = float(at + 12);
    if (top - bottom <= PICTURE_HEIGHT || pdf.FPDFImageObj_GetImageFilterCount(object) !== 1) continue;
    if (text(pdf.FPDFImageObj_GetImageFilter(object, 0, 0, 0), (p, l) => pdf.FPDFImageObj_GetImageFilter(object, 0, p, l)) !== "DCTDecode") continue;
    found.push({ bottom, middle: (bottom + top) / 2, jpeg: () => {
      const length = pdf.FPDFImageObj_GetImageDataRaw(object, 0, 0), p = malloc(length);
      pdf.FPDFImageObj_GetImageDataRaw(object, p, length);
      const bytes = heap.HEAPU8.slice(p, p + length);
      free(p);
      return bytes;
    } });
  }
  return found;
}
/** The picture of an article is drawn right above its headline; its cut-off lower edge can lie behind it. */
const pictureAbove = (pictures, y) => pictures.filter((p) => p.middle > y && y > p.bottom - 50).sort((a, b) => a.middle - b.middle)[0]?.jpeg() ?? null;

export async function readClippings(bytes) {
  const pdf = await start(), { malloc, free } = pdf.pdfium.wasmExports;
  const file = malloc(bytes.length), at = malloc(64);
  pdf.pdfium.HEAPU8.set(bytes, file);
  const document = pdf.FPDF_LoadMemDocument(file, bytes.length, "");
  try {
    const pages = document ? pdf.FPDF_GetPageCount(document) : 0;
    if (!pages || pages > MAX_PAGES) return [];
    const found = [];
    let kind = null, headline = [], current = null, picture = null;
    for (let number = 0; number < pages; number++) {
      const page = pdf.FPDF_LoadPage(document, number);
      const links = pageLinks(pdf, document, page, at), pictures = pagePictures(pdf, page, at);
      let lastY = null;
      for (const line of pageLines(pdf, page, at)) {
        const text = lineText(line), marker = MARKER.exec(text.replaceAll(" ", ""));
        if (marker) { kind = KINDS[marker[1]]; headline = []; current = null; picture = null; continue; }
        if (!kind) continue;
        if (!current) {
          if (!picture && !headline.length) picture = pictureAbove(pictures, line.y);
          const by = BYLINES.map((b) => b.exec(text)).find(Boolean)?.groups;
          if (by) {
            // The link is drawn under the byline.
            const below = links.filter((l) => l[0] < line.y + 2).sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? 1 : -1));
            const month = String(MONTHS.indexOf(by.month) + 1).padStart(2, "0");
            current = { kind, source: by.source, published: `${by.year}-${month}-${by.day.padStart(2, "0")}`,
              headline: headline.join(" "), url: below[0]?.[1] ?? "", picture, paragraphs: [] };
            found.push(current);
            lastY = line.y;
          } else if (line.size >= BODY_SIZE) headline.push(text);
          continue;
        }
        if (line.size < BODY_SIZE) continue;
        const { paragraphs } = current;
        const same = paragraphs.length && (lastY !== null ? lastY - line.y < 2 * line.size : !/[.؟!:]$/.test(paragraphs.at(-1)));
        if (same) paragraphs[paragraphs.length - 1] += ` ${text}`; else paragraphs.push(text);
        lastY = line.y;
      }
      pdf.FPDF_ClosePage(page);
    }
    return found.map(({ paragraphs, ...c }) => ({ ...c, text: paragraphs.join("\n") }));
  } finally {
    if (document) pdf.FPDF_CloseDocument(document);
    free(at);
    free(file);
  }
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope)
  self.onmessage = async ({ data }) => {
    try { self.postMessage({ clippings: await readClippings(new Uint8Array(data)) }); } catch (e) {
      self.postMessage({ error: e instanceof TypeError ? "Network" : "Unreadable" });
    }
  };
