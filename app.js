/** The reader: sign-in, home, news, saved, reports, settings and article pages. */
import {
  ALONE, CATEGORIES, FOLDER_PICTURE, addShare, annotate, api, ask, categoryName, count, data, day, dayTime, deliver, errorText,
  field, get, groupBy, h, iso, isoDay, isoShift, isSyncing, normalize, post, reload, select, session, signIn, signOut,
  storyOf, sync, toast, transact,
} from "./core.js";
import { backup, counts, csv, pdf, restore, tally } from "./report.js";

/** The iPhone copy reads the news folder itself; the server's copy leaves that to the server. */
const view = document.getElementById("view");
let folder = null;
if (ALONE) try { folder = await import("./folder.js"); } catch (e) {  // iOS before 16.4 cannot read that file at all
  view.replaceChildren(h("p", { class: "empty" }, "تعذر تشغيل البرنامج. يحتاج iOS 16.4 أو أحدث: افتح إعدادات الآيفون ← عام ← تحديث البرنامج. إذا كان هاتفك محدّثًا فتأكد من الإنترنت ثم افتح البرنامج مرة أخرى."));
  throw e;
}
const tabs = document.getElementById("tabs");
const ICONS = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z", news: "M4 4h16v16H4zM8 8h8M8 12h8M8 16h5", saved: "M6 4h12v16l-6-5-6 5z",
  reports: "M4 20h16M7 20v-8M12 20V5M17 20v-5", manage: "M4 6h10M18 6h2M4 12h2M10 12h10M4 18h10M18 18h2M16 4v4M8 10v4M16 16v4",
  settings: "M12 9a3 3 0 100 6 3 3 0 000-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1",
};
const TABS = [["home", "الرئيسية"], ["news", "الأخبار"], ["saved", "المحفوظات"], ["reports", "التقارير"], ["manage", "الإدارة"], ["settings", "الإعدادات"]];

// ---- Pages by address: #/news, #/article/<id>, #/manage/<section>.
const scrolls = new Map();
let current = "", drawing = 0;
async function render(keepScroll = false) {
  const turn = ++drawing;
  const [page = "home", argument] = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const address = `${page}/${argument ?? ""}`;
  if (current && !keepScroll) scrolls.set(current, view.scrollTop);
  const top = address === current ? view.scrollTop : page === "article" ? 0 : scrolls.get(address) ?? 0;
  if (!session.signedIn && !data.articles.length) {
    tabs.hidden = true; current = "";
    view.replaceChildren(...welcome());
    return;
  }
  const pages = { home, news, saved, reports, settings, article: () => article(argument) };
  let content;
  if (page === "manage" && session.can("admin", "editor")) {
    const { manage } = await import("./admin.js");
    content = await manage(argument, () => render(true));
  } else content = (pages[page] ?? home)();
  if (turn !== drawing) return;  // the user has already moved on
  view.replaceChildren(...content);
  view.scrollTop = top;
  if (address !== current && current) view.focus({ preventScroll: true });
  current = address;
  drawTabs(page);
}
addEventListener("hashchange", () => render());

function icon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", ICONS[name]); svg.append(path);
  return svg;
}
function drawTabs(page) {
  tabs.hidden = false;
  tabs.replaceChildren(...TABS.filter(([key]) => key !== "manage" || session.can("admin", "editor")).map(([key, label]) =>
    h("a", { href: `#/${key}`, "aria-current": key === page && "page",
      onclick: () => { if (key === page) view.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); } }, icon(key), label)));
}
/** The bar on top of every page. It is dark in both themes: an iPhone writes the clock in white over it. */
const heading = (text, ...more) => h("header", { class: "bar-top" }, h("div", {}, h("h1", { class: "grow" }, text), more));
const monthFormat = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { month: "long", year: "numeric", timeZone: "UTC" });
const monthOf = (a) => (a.publishedAt ? iso(a.publishedAt).slice(0, 7) : "");
/** The stories under the name of their month, as in an archive. */
const byMonth = (list) => [...groupBy(list, monthOf)].map(([month, items]) => h("section", { class: "month" },
  h("h2", {}, month ? monthFormat.format(Date.parse(`${month}-01`)) : "بلا تاريخ"), h("div", { class: "panel" }, items.map((a) => card(a)))));

// ---- Pieces.
const showPictures = () => localStorage.getItem("pictures") !== "off";
/** The picture the publisher shows with this article, or nothing. */
function picture(a, props) {
  if (!a.imageUrl || !showPictures()) return null;
  if (a.imageUrl.startsWith(FOLDER_PICTURE)) {  // out of the PDF, stored on this phone
    const own = h("img", { ...props, alt: "", hidden: true });
    get("meta", `picture:${a.imageUrl.slice(FOLDER_PICTURE.length)}`).then((jpeg) => {
      if (!jpeg) return own.remove();
      own.onload = () => URL.revokeObjectURL(own.src);
      own.src = URL.createObjectURL(new Blob([jpeg], { type: "image/jpeg" }));
      own.hidden = false;
    });
    return own;
  }
  const img = h("img", { ...props, src: a.imageUrl.replace(/^http:/, "https:"), alt: "", loading: "lazy", referrerpolicy: "no-referrer" });
  img.addEventListener("error", () => img.remove(), { once: true });
  return img;
}
const byline = (a) => [a.sourceName, a.publishedAt && day(a.publishedAt)].filter(Boolean).join(" · ");

function card(a, { large = false } = {}) {
  const copies = data.stories.get(storyOf(a))?.length ?? 1;
  return h("a", { class: large ? "card story large" : "card story", href: `#/article/${a.id}` },
    large && picture(a, { class: "wide" }),
    h("div", { class: "row side" },
      h("div", { class: "grow" }, h("small", {}, byline(a)), h(large ? "h2" : "h3", {}, a.headline), a.excerpt && h("p", {}, a.excerpt)),
      !large && picture(a, { class: "thumb" })),
    h("div", { class: "row meta" }, h("span", { class: "tag" }, categoryName(a.category)),
      copies > 1 && h("small", {}, `نُشر في ${count(copies, "مادة واحدة", "مادتين", "مواد", "مادة")}`),
      a.verification === "review" && h("span", { class: "tag warn" }, "يحتاج مراجعة"),
      data.notes.get(a.id)?.saved && h("span", { class: "tag warn" }, "محفوظ")));
}
/** One report for every story: the newest that has a picture, if any has. */
const newest = (list) => [...groupBy(list, storyOf).values()].map((x) => x.find((a) => a.imageUrl) ?? x[0]);

async function syncNow(quiet = false) {
  if (!session.signedIn || isSyncing()) return;
  const before = new Set(data.articles.map((a) => a.id));
  const run = sync();
  if (!quiet) render(true);
  try {
    await run;
    const fresh = data.articles.filter((a) => !before.has(a.id));
    if (!quiet || (fresh.length && before.size)) toast(fresh.length
      ? `وصل ${count(fresh.length, "خبر جديد", "خبران جديدان", "أخبار جديدة", "خبرًا جديدًا")}` : "لا توجد أخبار جديدة");
    localStorage.removeItem("sync_error");
    if (quiet && !fresh.length && !/^(home|$)/.test(current)) return;
  } catch (e) {
    if (quiet && e instanceof TypeError) return;  // simply offline
    localStorage.setItem("sync_error", errorText(e));
    if (!quiet) toast(errorText(e));
  }
  if (!document.querySelector("dialog[open]") && !/^(article|manage|settings|news)/.test(current)) render(true);
}

// ---- Pages.
function welcome() {
  return [h("header", { class: "hero" }, h("div", {}, h("img", { src: "icon-192.png", alt: "" }),
    h("div", {}, h("h1", {}, "المشوار"), h("p", {}, "أخبار د. محمود سعيد")))),
  h("section", { class: "stack" }, ALONE ? (installed() || !apple() ? [folderCard(), newsFile()] : null) : loginForm(), installHelp())];
}
const passwords = (note) => [h("p", {}, note), field("كلمة مرور النسخة (8 أحرف على الأقل)", h("input", { name: "password", type: "password", minlength: 8, required: true, dir: "ltr", autocomplete: "off" }))];
/** A button that adds the contents of a backup file, made here or by the Android app. */
function restoreButton(label, main = false) {
  const chooser = h("input", { type: "file", hidden: true, onchange: () => {
    const file = chooser.files[0];
    chooser.value = "";
    if (file) ask(label, passwords("تُضاف الأخبار والملاحظات الناقصة. لا يُحذف شيء مما على الجهاز."), "إضافة", async (f) => {
      const before = data.articles.length;
      await restore(file, f.get("password")); await reload();
      navigator.storage?.persist?.();  // asks the phone not to clear the archive
      toast(`تمت الإضافة. المواد الجديدة: ${data.articles.length - before}`); render(true);
    });
  } });
  return [h("button", { class: main ? "main" : null, onclick: () => chooser.click() }, label), chooser];
}
let folderNote = "", folderProblem = "";
/** Reads the folder now. A quiet run says nothing when there is nothing new. */
async function checkFolder(quiet = false) {
  if (!folder || folder.isReading() || !await folder.connected()) return;
  folderProblem = "";
  const show = (text) => { folderNote = text; for (const el of document.querySelectorAll(".folder-note")) el.textContent = text; };
  show("جارٍ الفحص…");
  try {
    const added = await folder.check((name) => show(`جارٍ قراءة \u2066${name}\u2069…`), quiet);
    if (added || !quiet) toast(added ? `المواد الجديدة: ${added}` : "لا توجد أخبار جديدة");
  } catch (e) {
    folderProblem = errorText(e);
    if (!quiet) toast(folderProblem);
    await reload();  // files that were read before the failure stay
  }
  show("");
  if (!document.querySelector("dialog[open]") && !/^(article|news)/.test(current)) render(true);
}
const outside = (href, text) => h("a", { class: "button", href, target: "_blank", rel: "noopener noreferrer" }, text);
function folderCard() {
  const box = h("div", { class: "card" }, h("h2", {}, "فولدر الأخبار"));
  const note = () => h("p", { class: "small folder-note", role: "status" }, folderNote);
  folder.connected().then(async (on) => {
    if (on) {
      const last = (await transact(["meta"], (s, wait) => wait(s("meta").get("folder_last"))));
      box.append(h("p", {}, last ? `آخر فحص: ${dayTime(last)}` : "الفولدر مربوط."), note(), folderProblem && h("p", { class: "notice" }, folderProblem) || "",
        h("p", { class: "small" }, "يُفحص الفولدر كلما فتحت البرنامج. الأخبار وصورها تأتي من ملفات الفولدر فقط."),
        h("div", { class: "row" }, h("button", { class: "main", onclick: () => checkFolder() }, "فحص الآن"),
          h("button", { onclick: () => ask("حذف المفتاح", h("p", {}, "سيتوقف التحديث من الفولدر. الأخبار الموجودة وملاحظاتك تبقى كما هي."), "حذف المفتاح", async () => { await folder.disconnect(); render(true); }, { danger: true }) }, "حذف المفتاح")));
      return;
    }
    const error = h("p", { class: "error", role: "alert", hidden: true }), button = h("button", { class: "main" }, "حفظ وتجربة");
    box.append(h("p", { class: "small" }, "يقرأ البرنامج الفولدر بنفسه ويضيف الأخبار الجديدة فقط. يحتاج مفتاحًا مجانيًا من Google، مرة واحدة:"),
      h("ol", { class: "small" }, h("li", {}, "افتح الصفحة التالية بحساب Google واضغط Enable. ", h("br"), outside("https://console.cloud.google.com/apis/library/drive.googleapis.com", "فتح صفحة التشغيل")),
        h("li", {}, "افتح صفحة المفاتيح، واضغط Create credentials ثم API key، وانسخ المفتاح. ", h("br"), outside("https://console.cloud.google.com/apis/credentials", "فتح صفحة المفاتيح")),
        h("li", {}, "الصق المفتاح ورابط الفولدر هنا. يُحفظان على هذا الهاتف فقط، ولا ترسل المفتاح لأحد.")),
      h("form", { onsubmit: async (e) => {
        e.preventDefault();
        button.disabled = true; error.hidden = true;
        try { const typed = new FormData(e.target); await folder.connect(typed.get("key"), typed.get("folder")); await render(true); checkFolder(); } catch (err) { error.textContent = errorText(err); error.hidden = false; }
        button.disabled = false;
      } }, field("مفتاح Google", h("input", { name: "key", type: "password", required: true, dir: "ltr", autocomplete: "off", autocapitalize: "none" })),
        field("رابط الفولدر", h("input", { name: "folder", type: "url", required: true, dir: "ltr", autocomplete: "off", placeholder: "https://drive.google.com/drive/folders/…" })), error, h("div", { class: "row" }, button)));
  });
  return box;
}
const newsFile = () => h("div", { class: "card" }, h("h2", {}, "نقل الأخبار والملاحظات من هاتف أندرويد (اختياري)"), h("ol", { class: "small" },
  h("li", {}, "على هاتف أندرويد افتح «المشوار»، ثم الإعدادات ← النسخ الاحتياطي ← إنشاء نسخة احتياطية، واختر كلمة مرور."),
  h("li", {}, "أرسل الملف إلى الآيفون بواتساب أو البريد، واحفظه في «الملفات»."),
  h("li", {}, "اضغط الزر واختر الملف واكتب كلمة المرور. لا يتكرر أي خبر.")), restoreButton("اختيار ملف الأخبار"));
function loginForm() {
  const error = h("p", { class: "error", role: "alert", hidden: true });
  const button = h("button", { class: "main" }, "تسجيل الدخول");
  const form = h("form", { class: "card", onsubmit: async (e) => {
    e.preventDefault();
    button.disabled = true; button.textContent = "جارٍ الدخول…"; error.hidden = true;
    try {
      const f = new FormData(form);
      await signIn(f.get("username").trim(), f.get("password"));
      await sync();
      location.hash = "#/home";
      render();
    } catch (err) {
      error.textContent = errorText(err); error.hidden = false;
      button.disabled = false; button.textContent = "تسجيل الدخول";
      if (session.signedIn) render();
    }
  } }, h("h2", {}, "تسجيل الدخول"),
  field("اسم المستخدم", h("input", { name: "username", required: true, autocomplete: "username", autocapitalize: "none", dir: "ltr" })),
  field("كلمة المرور", h("input", { name: "password", type: "password", required: true, autocomplete: "current-password", dir: "ltr" })),
  error, button);
  return form;
}
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const apple = () => /iPhone|iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
function installHelp() {
  if (installed()) return null;
  return h("div", { class: "card" }, h("h3", {}, "تثبيت البرنامج على الشاشة الرئيسية"), h("p", {}, apple()
    ? "افتح هذه الصفحة في Safari، اضغط زر المشاركة (مربع يخرج منه سهم)، ثم «إضافة إلى الشاشة الرئيسية»، وافتح البرنامج من أيقونته " + (ALONE ? "وأكمل الخطوات من هناك." : "وسجّل الدخول هناك.")
    : "من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية»."));
}

function home() {
  const stories = newest(data.articles), monthStart = isoShift(iso(Date.now()), -29);
  const month = newest(data.articles.filter((a) => a.publishedAt && iso(a.publishedAt) >= monthStart)).length;
  const error = localStorage.getItem("sync_error"), oldest = data.articles.findLast?.((a) => a.publishedAt) ?? data.articles.at(-1);
  return [
    h("header", { class: "hero" },
      h("div", {}, h("img", { src: "icon-192.png", alt: "" }), h("div", { class: "grow" }, h("h1", {}, "المشوار"), h("p", {}, "أخبار د. محمود سعيد"))),
      h("a", { class: "find", href: "#/news" }, "ابحث في كل الأخبار")),
    h("section", { class: "stack" },
      error && h("p", { class: "notice" }, error),
      stories[0] ? card(stories[0], { large: true }) : h("p", { class: "empty" }, "لا توجد أخبار بعد. اضغط «تحديث الآن»."),
      h("div", { class: "panel numbers" }, [["أخبار مختلفة", stories.length], ["آخر 30 يومًا", month], ["مصادر", new Set(data.articles.map((a) => a.sourceName)).size]]
        .map(([label, n]) => h("div", {}, h("b", {}, n), h("small", {}, label)))),
      stories.length > 1 && h("div", { class: "panel" }, stories.slice(1, 10).map((a) => card(a))),
      h("a", { class: "button", href: "#/news" }, "كل الأخبار"),
      ALONE ? folderCard() : h("div", { class: "card" }, h("p", {}, data.lastSync ? `آخر تحديث: ${dayTime(data.lastSync)}` : "لم يُحدَّث بعد"),
        h("button", { class: "main", disabled: isSyncing() || !session.signedIn, onclick: () => syncNow() }, isSyncing() ? "جارٍ التحديث…" : "تحديث الآن")),
      oldest?.publishedAt && h("p", { class: "small" }, `أقدم خبر في الأرشيف: ${day(oldest.publishedAt)}. الأرشيف يضم ما أمكن العثور عليه، وقد توجد أخبار أخرى لم تُكتشف.`)),
  ];
}

const filter = { q: "", year: "", source: "", category: "", from: "", until: "", limit: 40 };
function matching() {
  const words = normalize(filter.q).split(" ").filter(Boolean);
  return data.articles.filter((a) => {
    const date = a.publishedAt ? iso(a.publishedAt) : "";
    const text = `${a.searchText} ${data.notes.get(a.id)?.searchText ?? ""}`;
    return (!filter.source || a.sourceName === filter.source) && (!filter.category || a.category === filter.category)
      && (!filter.year || date.startsWith(filter.year)) && (!filter.from || date >= filter.from)
      && (!filter.until || (date && date <= filter.until)) && words.every((w) => text.includes(w));
  });
}
function news() {
  const list = h("section", { class: "stack" }), chips = h("div", { class: "chips" });
  const change = (values) => { Object.assign(filter, { limit: 40 }, values); drawChips(); draw(); };
  const pick = (name, label, options) => select({ "aria-label": label, onchange: (e) => change({ [name]: e.target.value, ...(name === "year" && { from: "", until: "" }) }) },
    [["", label], ...options], filter[name]);
  function drawChips() {
    const years = [...new Set(data.articles.filter((a) => a.publishedAt).map((a) => iso(a.publishedAt).slice(0, 4)))].sort().reverse();
    const range = filter.from || filter.until;
    chips.replaceChildren(...[pick("year", "كل السنوات", years.map((y) => [y, y])),
      pick("source", "كل المصادر", tally(data.articles, (a) => a.sourceName).map(([s, n]) => [s, `${s} (${n})`])),
      pick("category", "كل التصنيفات", Object.entries(CATEGORIES)),
      h("button", { class: "chip", "aria-pressed": String(Boolean(range)), onclick: () => askRange((from, until) => change({ from, until, year: "" })) },
        range ? `${isoDay(filter.from)} – ${isoDay(filter.until)}` : "فترة محددة"),
      (filter.year || filter.source || filter.category || range) && h("button", { class: "chip", onclick: () => change({ year: "", source: "", category: "", from: "", until: "" }) }, "إزالة التصفية"),
    ].filter(Boolean));
  }
  function draw() {
    const found = matching(), stories = newest(found);
    list.replaceChildren(h("small", {}, counts(found)), ...byMonth(stories.slice(0, filter.limit)),
      ...(stories.length ? [] : [h("p", { class: "empty" }, "لا توجد أخبار مطابقة. جرّب كلمة أقصر أو أزل التصفية.")]),
      ...(stories.length > filter.limit ? [h("button", { onclick: () => { filter.limit += 40; draw(); } }, "عرض المزيد")] : []));
  }
  let typing;
  const box = h("input", { type: "search", value: filter.q, placeholder: "ابحث في كل الأخبار", "aria-label": "بحث", enterkeyhint: "search",
    oninput: (e) => { filter.q = e.target.value; filter.limit = 40; clearTimeout(typing); typing = setTimeout(draw, 160); } });
  drawChips(); draw();
  return [h("header", { class: "bar-top" }, h("h1", { class: "unseen" }, "الأخبار"), h("div", {}, box)), h("div", { class: "filters" }, chips), list];
}
function askRange(done) {
  const today = iso(Date.now());
  ask("فترة محددة", [field("من", h("input", { type: "date", name: "from", required: true, max: today, value: filter.from })),
    field("إلى", h("input", { type: "date", name: "until", required: true, max: today, value: filter.until || today }))], "موافق", (f) => {
    const dates = [f.get("from"), f.get("until")].sort();
    done(dates[0], dates[1]);
  });
}

function article(id) {
  const a = data.articles.find((x) => x.id === id);
  const back = h("button", { class: "plain", onclick: () => (history.length > 1 ? history.back() : (location.hash = "#/home")) }, "رجوع");
  if (!a) return [h("header", { class: "bar-top" }, h("div", {}, back)), h("p", { class: "empty" }, "هذا الخبر غير موجود على الجهاز")];
  const note = data.notes.get(id), text = a.bodyText ?? a.excerpt;
  const others = (data.stories.get(storyOf(a)) ?? []).filter((x) => x.id !== id);
  const saveButton = h("button", { "aria-pressed": String(Boolean(note?.saved)), onclick: async () => {
    await annotate(id, { saved: !data.notes.get(id)?.saved });
    const on = Boolean(data.notes.get(id)?.saved);
    saveButton.textContent = on ? "محفوظ ✓" : "حفظ الخبر";
    saveButton.setAttribute("aria-pressed", String(on));
  } }, note?.saved ? "محفوظ ✓" : "حفظ الخبر");
  let timer;
  const store = () => { clearTimeout(timer); return annotate(id, { note: noteBox.value, tags: tagBox.value }).catch((e) => toast(errorText(e))); };
  const later = () => { clearTimeout(timer); timer = setTimeout(store, 600); };
  const noteBox = h("textarea", { oninput: later, onchange: store }, note?.note ?? "");
  const tagBox = h("input", { oninput: later, onchange: store, value: note?.tags ?? "" });
  const share = () => (navigator.share ? navigator.share({ title: a.headline, text: `${a.headline}\n${a.sourceName}`, url: a.url ?? undefined }).catch(() => {})
    : navigator.clipboard.writeText([a.headline, a.sourceName, a.url].filter(Boolean).join("\n")).then(() => toast("نُسخ الخبر والرابط"), () => toast("تعذر النسخ. افتح الخبر في موقعه وانسخ الرابط من هناك.")));
  const facts = [["تاريخ النشر", a.publishedAt && (a.dateOnly ? day(a.publishedAt) : dayTime(a.publishedAt))], ["تاريخ الاكتشاف", dayTime(a.discoveredAt)],
    ["الكاتب", a.author], ["التصنيف", categoryName(a.category)], ["درجة الثقة", `${a.confidence}% · ${a.verification === "confirmed" ? "مؤكد" : "يحتاج مراجعة"}`]];
  return [h("header", { class: "bar-top" }, h("div", {}, back, h("span", { class: "grow" }), saveButton, h("button", { onclick: share }, "مشاركة"))),
    h("article", { class: "stack" }, h("small", {}, byline(a)), h("h1", {}, a.headline),
      h("div", { class: "row" }, h("span", { class: "tag" }, categoryName(a.category)), a.verification === "review" && h("span", { class: "tag warn" }, "يحتاج مراجعة")),
      a.removedByServer && h("div", { class: "notice" }, "أُزيل هذا الخبر من الخادم. بقيت نسختك لأنك حفظتها. ", h("button", { class: "danger", onclick: async () => {
        await transact(["articles", "annotations"], (s) => { s("articles").delete(id); s("annotations").delete(id); });
        await reload(); location.hash = "#/saved";
      } }, "حذف")),
      a.imageUrl && showPictures() && picture(a, { class: "photo" }),
      text && h("h3", {}, a.bodyText ? "نص الخبر" : "ما ورد عنه في الخبر"), text && h("p", { class: "text" }, text.replaceAll(" … ", "\n\n")),
      a.archiveLevel !== "full" && h("p", { class: "small" }, text ? "نسخة جزئية: الفقرات التي تذكره فقط، حفاظًا على حقوق الناشر. النص الكامل في موقعه."
        : "العنوان والرابط فقط: الموقع لا يسمح بحفظ النص."),
      a.url && h("a", { class: "button main", href: a.url, target: "_blank", rel: "noopener noreferrer" }, "فتح الخبر في موقعه"),
      others.length > 0 && [h("hr"), h("h3", {}, "نُشر أيضًا في"), h("div", { class: "panel" }, others.map((o) => h("a", { class: "also", href: `#/article/${o.id}` }, h("small", {}, byline(o)), o.headline)))],
      h("hr"), field("ملاحظتي", noteBox), field("وسومي (افصل بينها بمسافة)", tagBox), h("hr"), h("h3", {}, "بيانات الخبر"),
      h("dl", { class: "facts" }, facts.filter((f) => f[1]).map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])))];
}

function saved() {
  const list = newest(data.articles.filter((a) => data.notes.has(a.id)));
  return [heading("المحفوظات", !ALONE && h("button", { onclick: () => askLink() }, "إضافة خبر")),
    h("section", { class: "stack" },
      data.shares.length > 0 && [h("h3", {}, "روابط أضفتها"), h("small", {}, "تُرسل إلى الخادم عند الاتصال به، ثم تظهر مع الأخبار."),
        data.shares.map((s) => h("div", { class: "card" }, h("h3", {}, s.text || s.url), h("small", {}, dayTime(s.createdAt)), s.error && h("p", { class: "error" }, s.error),
          h("div", { class: "row" }, h("a", { class: "button", href: s.url, target: "_blank", rel: "noopener noreferrer" }, "فتح الرابط"),
            h("button", { class: "danger", onclick: async () => { await transact(["shares"], (t) => { t("shares").delete(s.id); }); await reload(); render(true); } }, "حذف"))))],
      list.length ? h("div", { class: "panel" }, list.map((a) => card(a))) : h("p", { class: "empty" }, "لم تحفظ أي خبر بعد. افتح خبرًا واضغط «حفظ الخبر»، أو اكتب عليه ملاحظة."))];
}
function askLink() {
  ask("إضافة خبر", [field("رابط الخبر", h("input", { name: "url", type: "url", required: true, dir: "ltr", placeholder: "https://" })),
    field("نص الخبر أو عنوانه (اختياري)", h("textarea", { name: "text" }))], "حفظ", async (f) => {
    const url = f.get("url").trim();
    if (!/^https?:\/\/[^/\s]+\.[^/\s]+/.test(url)) throw new Error("اكتب رابطًا كاملًا يبدأ بـ https://");
    await addShare(url, f.get("text").trim());
    toast("حُفظ الرابط");
    render(true);
    syncNow(true).then(() => render(true));
  });
}

const period = { key: "month", from: "", until: "" };
/** Kept outside the screen, which a finished sync may redraw while a report is being made. */
let report = null;
const REPORT_BUSY = (n) => (n ? `جارٍ الإنشاء… صفحة ${n}` : "جارٍ الإنشاء…");
async function makeReport(label, articles) {
  const mine = report = { label, articles, busy: true, pages: 0, file: null };
  const redraw = () => { if (location.hash === "#/reports") render(true); };
  redraw();
  try {
    mine.file = await pdf("التقرير الإعلامي: د. محمود سعيد", label, articles, (n) => {
      mine.pages = n;
      const button = document.getElementById("make");
      if (button) button.textContent = REPORT_BUSY(n);
    });
  } catch (e) { toast(errorText(e)); }
  mine.busy = false;
  redraw();
}
function reports() {
  const today = iso(Date.now());
  const ranges = { day: [today, today], week: [isoShift(today, -6), today], month: [`${today.slice(0, 8)}01`, today], year: [`${today.slice(0, 5)}01-01`, today],
    all: null, custom: [period.from, period.until] };
  const range = ranges[period.key];
  const chosen = range ? data.articles.filter((a) => a.publishedAt && iso(a.publishedAt) >= range[0] && iso(a.publishedAt) <= range[1]) : data.articles;
  const label = !range ? "كل الأرشيف" : range[0] === range[1] ? isoDay(range[0]) : `${isoDay(range[0])} – ${isoDay(range[1])}`;
  const made = report?.label === label && report.articles.length === chosen.length ? report : null;
  const make = h("button", { id: "make", class: "main", disabled: !chosen.length || Boolean(report?.busy), onclick: () => makeReport(label, chosen) },
    report?.busy ? REPORT_BUSY(report.pages) : "إنشاء تقرير PDF");
  const ready = made?.file && h("button", { class: "main", onclick: () => deliver(made.file, `almeshwar-report-${today}.pdf`) }, "التقرير جاهز: مشاركة أو حفظ");
  const years = [...groupBy(data.articles.filter((a) => a.publishedAt), (a) => iso(a.publishedAt).slice(0, 4))]
    .map(([y, list]) => [y, newest(list).length]).sort((a, b) => b[0] - a[0]);
  return [heading("التقارير"), h("section", { class: "stack" },
    h("div", { class: "card" }, h("h3", {}, "تقرير عن فترة"), h("div", { class: "chips wrap" },
      [["day", "اليوم"], ["week", "آخر 7 أيام"], ["month", "هذا الشهر"], ["year", "هذه السنة"], ["all", "كل الأرشيف"], ["custom", "فترة أحددها"]]
        .map(([key, name]) => h("button", { class: "chip", "aria-pressed": String(period.key === key), onclick: () => {
          if (key === "custom") askRange((from, until) => { Object.assign(period, { key, from, until }); render(true); });
          else { period.key = key; render(true); }
        } }, name))),
    h("h3", {}, label), h("small", {}, counts(chosen)), make, ready,
    h("button", { disabled: !chosen.length, onclick: () => deliver(csv(chosen), `almeshwar-news-${today}.csv`) }, "تصدير جدول Excel (CSV)")),
    chart("عدد الأخبار حسب السنة", years, "48px"), chart("المواد حسب المصدر", tally(data.articles, (a) => a.sourceName)),
    chart("المواد حسب التصنيف", tally(data.articles, (a) => categoryName(a.category))))];
}
function chart(title, list, width = "130px") {
  const top = Math.max(1, ...list.map((x) => x[1]));
  return h("div", { class: "card" }, h("h3", {}, title), list.map(([name, n]) => {
    const bar = h("i");
    bar.style.width = `${(100 * n) / top}%`;
    const row = h("div", { class: "bar" }, h("span", {}, name), h("span", {}, bar), h("b", {}, n));
    row.style.setProperty("--label", width);
    return row;
  }));
}

function settings() {
  const user = session.user;
  const theme = localStorage.getItem("theme") ?? "system";
  const space = h("small", {});
  navigator.storage?.estimate?.().then((e) => { space.textContent = `المساحة المستخدمة: ${(e.usage / 1048576).toFixed(1)} ميجابايت`; });
  return [heading("الإعدادات"), h("section", { class: "stack" },
    session.signedIn ? h("div", { class: "card" }, h("h3", {}, "الحساب"), h("p", {}, `${user.username} · ${{ admin: "مدير", editor: "محرر", viewer: "قارئ" }[user.role]}`),
      h("div", { class: "row" }, h("button", { class: "main", onclick: () => syncNow() }, "تحديث الآن"),
        h("button", { onclick: async () => { await push(false).catch(() => {}); await signOut(); render(); } }, "تسجيل الخروج")),
      h("small", {}, "بعد الخروج تبقى الأخبار المحفوظة على هذا الجهاز.")) : ALONE ? [folderCard(), newsFile()] : loginForm(),
    session.signedIn && notifications(),
    h("div", { class: "card" }, h("h3", {}, "المظهر"), h("div", { class: "chips wrap" }, [["system", "حسب الجهاز"], ["light", "فاتح"], ["dark", "داكن"]].map(([key, name]) =>
      h("button", { class: "chip", "aria-pressed": String(theme === key), onclick: () => { localStorage.setItem("theme", key); applyTheme(); render(true); } }, name))),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: showPictures(), onchange: (e) => localStorage.setItem("pictures", e.target.checked ? "on" : "off") }), "إظهار صور الأخبار")),
    h("div", { class: "card" }, h("h3", {}, "مساحة التخزين"), h("p", {}, counts(data.articles)), space,
      h("div", { class: "row" }, h("button", { onclick: () => ask("حذف الصور", h("p", {}, "ستُحذف صور الأخبار من الجهاز. الأخبار وملاحظاتك تبقى كما هي." + (ALONE ? " تعود صور كل سنة عندما يتغير ملفها في الفولدر." : "")), "حذف", async () => {
        await caches.delete("pictures-1");
        await transact(["meta"], (s) => { s("meta").delete(IDBKeyRange.bound("picture:", "picture:\uffff")); });  // those out of the folder's files
        toast("حُذفت الصور"); render(true);
      }, { danger: true }) }, "حذف الصور"),
      h("button", { class: "danger", onclick: () => ask("حذف كل البيانات", h("p", {}, `ستُحذف من هذا الجهاز كل الأخبار ومحفوظاتك وملاحظاتك${ALONE ? "، ومعها مفتاح Google ورابط الفولدر" : ""}. أنشئ نسخة احتياطية أولًا إن أردت الاحتفاظ بها.`), "حذف الكل", async () => {
        localStorage.removeItem("sync_error"); folderProblem = ""; report = null;
        await transact(["articles", "annotations", "shares", "meta"], (s) => { for (const n of ["articles", "annotations", "shares", "meta"]) s(n).clear(); });
        await caches.delete("pictures-1"); await signOut(); await reload(); render();
      }, { danger: true }) }, "حذف كل البيانات"))),
    h("div", { class: "card" }, h("h3", {}, "النسخ الاحتياطي"), h("p", { class: "small" }, "ملف مشفّر يضم الأخبار ومحفوظاتك وملاحظاتك، ويعمل بين الآيفون وأندرويد. لا يضم الصور ولا بيانات الدخول."),
      h("div", { class: "row" }, h("button", { class: "main", onclick: () => ask("إنشاء نسخة احتياطية", passwords("لا يمكن فتح النسخة إذا نسيت كلمة المرور."), "إنشاء", async (f) => {
        const file = await backup(f.get("password"));
        ask("النسخة جاهزة", h("p", {}, "احفظها في مكان آمن."), "حفظ أو مشاركة", () => deliver(file, `almeshwar-${iso(Date.now())}.mshwr`));
      }) }, "إنشاء نسخة احتياطية"), restoreButton("استعادة نسخة"))),
    installHelp(),
    h("div", { class: "card" }, h("h3", {}, "عن البرنامج"), h("p", { class: "small" }, "المشوار، الإصدار 1.4. يجمع الأخبار المنشورة علنًا عن د. محمود سعيد، مدير عام معهد ناصر للبحوث والعلاج. الحقوق محفوظة لناشري الأخبار.")))];
}

// ---- Notifications. On an iPhone they exist only in the installed app (iOS 16.4 or later).
function notifications() {
  const box = h("div", { class: "card" }, h("h3", {}, "إشعار عند وصول خبر جديد"));
  if (!("PushManager" in window) || !("serviceWorker" in navigator)) {
    box.append(h("p", { class: "small" }, installed() ? "هذا الجهاز لا يدعم الإشعارات." : "على الآيفون: أضف البرنامج إلى الشاشة الرئيسية وافتحه من أيقونته، ثم فعّل الإشعارات من هنا."));
    return box;
  }
  const toggle = h("input", { type: "checkbox", disabled: true, onchange: async () => {
    toggle.disabled = true;
    try { await push(toggle.checked); toast(toggle.checked ? "ستصلك إشعارات الأخبار الجديدة" : "أُوقفت الإشعارات"); } catch (e) { toggle.checked = !toggle.checked; toast(errorText(e)); }
    toggle.disabled = false;
  } });
  navigator.serviceWorker.ready.then((r) => r.pushManager.getSubscription()).then((s) => { toggle.checked = Boolean(s); toggle.disabled = false; });
  box.append(h("label", { class: "check" }, toggle, "تشغيل الإشعارات على هذا الجهاز"));
  return box;
}
async function push(on) {
  const registration = await navigator.serviceWorker?.ready;
  const old = await registration?.pushManager?.getSubscription();
  if (!on) {
    if (old) { await post("/push/unsubscribe", { endpoint: old.endpoint }).catch(() => {}); await old.unsubscribe(); }
    return;
  }
  if (await Notification.requestPermission() !== "granted") throw new Error("الإشعارات مغلقة لهذا البرنامج من إعدادات الجهاز");
  const { key } = await api("/push/key");
  const subscription = old ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const { endpoint, keys } = subscription.toJSON();
  await post("/push/subscribe", { endpoint, p256dh: keys.p256dh, auth: keys.auth });
}

// ---- Start.
function applyTheme() {
  const theme = localStorage.getItem("theme") ?? "system";
  document.documentElement.dataset.theme = theme === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);
const connection = () => { document.getElementById("offline").hidden = navigator.onLine; };
addEventListener("offline", connection);
addEventListener("online", () => { connection(); syncNow(true); });
document.addEventListener("visibilitychange", async () => { if (!document.hidden && folder && await folder.isDue()) checkFolder(true); });
document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - (data.lastSync ?? 0) > 10 * 60000) syncNow(true); });
setInterval(async () => {
  if (document.hidden) return;
  syncNow(true);
  if (folder && await folder.isDue()) checkFolder(true);
}, 30 * 60000);
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.open) syncNow(true).then(() => { location.href = e.data.open; }); });

applyTheme();
connection();
if ("serviceWorker" in navigator) {
  if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener("controllerchange", () => toast("وصل تحديث للبرنامج. أغلقه وافتحه مرة أخرى لتشغيله."), { once: true });
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
try {
  await reload();
} catch {
  view.replaceChildren(h("p", { class: "empty" }, "المتصفح يمنع حفظ البيانات. أوقف وضع التصفح الخاص ثم افتح البرنامج مرة أخرى."));
  throw new Error("storage unavailable");
}
await render();
syncNow(true);
if (folder && await folder.isDue()) checkFolder(true);
