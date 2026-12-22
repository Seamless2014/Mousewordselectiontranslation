/**
 * 国际化一致性校验（出海：10 种界面语言 + 10 种释义目标语言）。
 *
 * 三条底线：
 *   1. 语言包必须齐全且 key 完全对齐 —— 缺 key 会在对应语言下显示空串。
 *   2. 界面文案不能硬编码 —— 静态标记走 data-i18n，运行时文案走 t()/tt()。
 *   3. 目标语言必须是白名单，且前端与后台的白名单一致 ——
 *      否则用户选了「日语」却拿到中文，或者把任意字符串拼进 URL。
 *
 * 运行：node test-i18n.js
 */
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log("  ✓ " + n); } else { fail++; console.log("  ✗ " + n + (x ? " → " + x : "")); } };

console.log("=".repeat(58));
console.log("国际化一致性校验");
console.log("=".repeat(58));

const readJson = p => JSON.parse(fs.readFileSync(p, "utf8"));

// 出海支持的语言（目录名）：简体、繁体、英、法、西、俄、日、韩、葡、希腊
const LOCALES = ["en", "zh_CN", "zh_TW", "fr", "es", "ru", "ja", "ko", "pt", "el"];
// 释义目标语言（BCP 47）
const TARGETS = ["zh-CN", "zh-TW", "en", "fr", "es", "ru", "ja", "ko", "pt", "el"];

// --- 1. 语言包齐全 ---
const packs = {};
const missingDir = [];
for (const lang of LOCALES) {
  try {
    packs[lang] = readJson(path.join(DIR, "_locales", lang, "messages.json"));
  } catch (e) {
    missingDir.push(lang);
  }
}
t("存在全部 " + LOCALES.length + " 个语言包（_locales/<lang>/messages.json）",
  missingDir.length === 0, "缺：" + missingDir.join(", "));

const en = packs.en || {};
const enKeys = Object.keys(en).sort();
t("en 语言包 key 数 > 0", enKeys.length > 0, String(enKeys.length));

// --- 2. 各语言 key 集合与 en 完全一致 ---
const diff = [];
for (const lang of LOCALES) {
  if (lang === "en" || !packs[lang]) continue;
  const keys = Object.keys(packs[lang]).sort();
  const miss = enKeys.filter(k => keys.indexOf(k) < 0);
  const extra = keys.filter(k => enKeys.indexOf(k) < 0);
  if (miss.length || extra.length || keys.length !== enKeys.length) {
    diff.push(lang + "（缺 " + (miss.join(",") || "无") + " / 多 " + (extra.join(",") || "无") + "）");
  }
}
t("10 个语言包的 key 集合与 en 完全一致", diff.length === 0, diff.join("; "));

// --- 3. 文案非空 ---
const emptyMsg = [];
for (const lang of LOCALES) {
  const pack = packs[lang] || {};
  for (const k of Object.keys(pack)) {
    if (!pack[k] || typeof pack[k].message !== "string" || !pack[k].message.trim()) {
      emptyMsg.push(lang + ":" + k);
    }
  }
}
t("所有文案均为非空字符串", emptyMsg.length === 0, emptyMsg.join(", "));

// --- 4. 占位符自洽（$NAME$ 必须在 placeholders 中声明）---
// 消息里出现 $HOST$ / $COUNT$ 必须声明，否则 Chrome 会原样输出。
const badPlaceholder = [];
for (const lang of LOCALES) {
  const pack = packs[lang] || {};
  for (const k of Object.keys(pack)) {
    const msg = (pack[k] && pack[k].message) || "";
    const used = (msg.match(/\$[A-Z_]+\$/g) || []).map(s => s.slice(1, -1).toLowerCase());
    const declared = Object.keys((pack[k] && pack[k].placeholders) || {}).map(s => s.toLowerCase());
    for (const u of used) if (declared.indexOf(u) < 0) badPlaceholder.push(lang + ":" + k + "($" + u + ")");
  }
}
t("占位符均有声明", badPlaceholder.length === 0, badPlaceholder.join(", "));

// 译文漏写 $COUNT$ / $HOST$ 时不会报错，只会显示「已导出 个单词」这类残句，
// 因此逐个 key 比对「占位符签名」是否与 en 一致。
const sigOf = msg => (msg.match(/\$[A-Z_]+\$/g) || []).sort().join(",") +
  "|" + (msg.match(/\$\d/g) || []).sort().join(",");
const sigDiff = [];
for (const lang of LOCALES) {
  if (lang === "en" || !packs[lang]) continue;
  for (const k of enKeys) {
    const a = sigOf((en[k] && en[k].message) || "");
    const b = sigOf((packs[lang][k] && packs[lang][k].message) || "");
    if (a !== b) sigDiff.push(lang + ":" + k);
  }
}
t("各语言占位符数量/位置与 en 一致（漏写会显示残句）", sigDiff.length === 0, sigDiff.join(", "));

// --- 5. manifest 接入 ---
const manifest = readJson(path.join(DIR, "manifest.json"));
t("manifest 声明 default_locale=en", manifest.default_locale === "en");
t("name 使用 __MSG_extName__", manifest.name === "__MSG_extName__");
t("description 使用 __MSG_extDesc__", manifest.description === "__MSG_extDesc__");
t("action 标题已国际化", manifest.action && manifest.action.default_title === "__MSG_extName__");
t("快捷键描述已国际化",
  manifest.commands && manifest.commands["toggle-hover-translate"] &&
  manifest.commands["toggle-hover-translate"].description === "__MSG_cmdToggle__");

// 内容脚本要运行时切换界面语言，必须能 fetch 语言包 → 需要 web_accessible_resources
const war = (manifest.web_accessible_resources || [])
  .reduce((acc, w) => acc.concat(w && w.resources || []), []);
t("manifest 通过 web_accessible_resources 暴露语言包",
  war.some(r => /_locales\/\*\/messages\.json/.test(r)), war.join(", "));

// --- 6. popup.html 中的 data-i18n 必须存在 ---
// Chrome 不会替换 HTML 里的 __MSG__（真机实测原样输出），因此界面文案
// 统一用 data-i18n / data-i18n-title 标记，由 popup.js 运行时注入。
const html = fs.readFileSync(path.join(DIR, "popup.html"), "utf8");
t("popup.html 不再使用 __MSG__ 占位符", !/__MSG_/.test(html));
const htmlKeys = Array.from(new Set(
  (html.match(/data-i18n(?:-title)?="([A-Za-z0-9_]+)"/g) || [])
    .map(s => s.replace(/^data-i18n(?:-title)?="/, "").replace(/"$/, ""))
));
const missHtml = htmlKeys.filter(k => !en[k]);
t("popup.html 标记的 " + htmlKeys.length + " 个 key 均存在",
  htmlKeys.length > 0 && missHtml.length === 0, missHtml.join(", "));

// --- 7. popup.js / content.js 引用的 key 必须存在 ---
const popupJs = fs.readFileSync(path.join(DIR, "popup.js"), "utf8");
const jsKeys = Array.from(new Set((popupJs.match(/\bt\("([A-Za-z0-9_]+)"/g) || [])
  .map(s => s.slice(3, -1))));
const missJs = jsKeys.filter(k => !en[k]);
t("popup.js 引用的 " + jsKeys.length + " 个 key 均存在", jsKeys.length > 0 && missJs.length === 0,
  missJs.join(", "));

const contentJs = fs.readFileSync(path.join(DIR, "content.js"), "utf8");
const contentKeys = Array.from(new Set((contentJs.match(/\btt\("([A-Za-z0-9_]+)"/g) || [])
  .map(s => s.replace(/^tt\("/, "").replace(/"$/, ""))));
const missContent = contentKeys.filter(k => !en[k]);
t("content.js 引用的 " + contentKeys.length + " 个 key 均存在",
  contentKeys.length > 0 && missContent.length === 0, missContent.join(", "));
t("气泡角标已国际化（不再直接拼接中文字面量）",
  /tt\("badgeLocal"/.test(contentJs) && !/="本地词库"/.test(contentJs));

// --- 8. 关键界面文案已不再硬编码中文 ---
const htmlNoComment = html
  .replace(/<style[\s\S]*?<\/style>/gi, "")
  .replace(/<!--[\s\S]*?-->/g, "");
const hardcoded = ["在此站点停用", "在线兜底翻译", "生词本", "显示悬浮球", "界面语言", "释义语言"];
t("popup.html 关键标签已改为 i18n", hardcoded.every(s => htmlNoComment.indexOf(s) < 0));

// --- 9. 运行时语言切换（chrome.i18n 无法运行时改，必须自建语言包加载）---
t("popup.js 运行时加载语言包（fetch _locales/<lang>/messages.json）",
  /fetch\(chrome\.runtime\.getURL\("_locales\/"\s*\+\s*lang\s*\+\s*"\/messages\.json"\)\)/.test(popupJs));
t("content.js 运行时加载语言包（fetch _locales/<lang>/messages.json）",
  /fetch\(chrome\.runtime\.getURL\("_locales\/"\s*\+\s*lang\s*\+\s*"\/messages\.json"\)\)/.test(contentJs));
t("popup.js 的 t() 优先读运行时语言包",
  /function t\(key, fallback, subs\)[\s\S]{0,180}uiPack\[key\]/.test(popupJs));
t("content.js 的 tt() 优先读运行时语言包",
  /function tt\(key, fallback, subs\)[\s\S]{0,200}uiPack\[key\]/.test(contentJs));
t("popup.html 提供界面语言下拉", /<select[^>]*id="uiLang"/.test(html));
t("popup.html 提供释义目标语言下拉", /<select[^>]*id="targetLang"/.test(html));

// 语言名用各自语言书写（切换后仍可认出），两个下拉共用一套 key
t("popup.js 用本地语言名渲染语言选项",
  /LANG_LABEL_KEYS/.test(popupJs) && /LANG_FALLBACK/.test(popupJs));

// resolveUiLang 行为：zh-TW/zh-HK → zh_TW，zh-CN → zh_CN，fr-CA → fr，未知 → en
function extractFn(src, name) {
  const i = src.indexOf("function " + name + "(");
  if (i < 0) return "";
  let depth = 0, j = src.indexOf("{", i);
  const start = j;
  for (; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") { depth--; if (!depth) { j++; break; } }
  }
  return src.slice(i, j);
}
const uiLangsSrc = (popupJs.match(/const\s+UI_LANGS\s*=\s*\[[^\]]*\];/) || [""])[0];
let resolveUiLang = null;
try {
  resolveUiLang = new Function(uiLangsSrc + "\n" + extractFn(popupJs, "resolveUiLang") +
    "\nreturn resolveUiLang;")();
} catch (_) {}
t("popup.js resolveUiLang 可提取执行", typeof resolveUiLang === "function");
if (typeof resolveUiLang === "function") {
  t("zh-TW / zh-HK 归到繁体语言包",
    resolveUiLang("zh-TW") === "zh_TW" && resolveUiLang("zh-HK") === "zh_TW");
  t("zh-CN / zh-Hans 归到简体语言包",
    resolveUiLang("zh-CN") === "zh_CN" && resolveUiLang("zh-Hans") === "zh_CN");
  t("带地区码的语言按主语言匹配（fr-CA → fr）", resolveUiLang("fr-CA") === "fr");
  t("未知语言回落 en", resolveUiLang("xx-YY") === "en");
}

// --- 10. 释义目标语言：白名单前后端一致 ---
const bgSrc = fs.readFileSync(path.join(DIR, "background.js"), "utf8");
const targetsOf = src => {
  const m = src.match(/const\s+TARGET_LANGS\s*=\s*\[([^\]]*)\]/);
  return m ? (m[1].match(/"[^"]+"/g) || []).map(s => s.replace(/"/g, "")) : [];
};
const bgTargets = targetsOf(bgSrc);
const contentTargets = targetsOf(contentJs);
const popupTargets = targetsOf(popupJs);
t("background.js 目标语言白名单恰为 " + TARGETS.length + " 种",
  bgTargets.length === TARGETS.length && TARGETS.every(x => bgTargets.indexOf(x) >= 0),
  bgTargets.join(","));
t("content.js / popup.js 的白名单与后台一致",
  contentTargets.join(",") === bgTargets.join(",") &&
  popupTargets.join(",") === bgTargets.join(","),
  "content=" + contentTargets.join(",") + " popup=" + popupTargets.join(","));

t("background.js 有目标语言归一化（非白名单回落 zh-CN）",
  /const TARGET_CANON = new Map\(TARGET_LANGS/.test(bgSrc) &&
  /function normalizeTarget\(raw\)[\s\S]{0,320}DEFAULT_TARGET/.test(bgSrc));
t("在线通道使用目标语言（Google tl= / MyMemory langpair）",
  /sl=" \+ encodeURIComponent\(source\)/.test(bgSrc) &&
  /tl=" \+ encodeURIComponent\(target\)/.test(bgSrc) &&
  /langpair=" \+\s*encodeURIComponent\(source\) \+ "\|"/.test(bgSrc));
t("在线缓存键含目标语言（不同语言不串味）",
  /const key = word \+ "\\u0000" \+ source \+ "\\u0000" \+ target;/.test(bgSrc));

t("content.js 离线词库只用于有语言对的目标语言（中/英）",
  /const OFFLINE_TARGETS = \["zh-CN", "en"\]/.test(contentJs) &&
  /function hasOfflinePair\(source\)[\s\S]{0,160}OFFLINE_TARGETS\.indexOf\(state\.targetLang\)/.test(contentJs) &&
  /const canOffline = hasOfflinePair\(source\);[\s\S]{0,120}requestLocal\(rawWord, phrases\)/.test(contentJs));
t("content.js 请求在线翻译时带上目标语言",
  /type: "HT_TRANSLATE",[\s\S]{0,120}target: state\.targetLang/.test(contentJs));
t("content.js 选段翻译同样带目标语言",
  /selEndInFull:[\s\S]{0,80}target: state\.targetLang/.test(contentJs));
t("content.js 监听目标语言变更（无需刷新页面）",
  /changes\.targetLang\) state\.targetLang = normalizeTargetLang/.test(contentJs));
t("content.js 监听界面语言变更",
  /changes\.uiLang\)\s*applyUiLang/.test(contentJs));

// 非法语言目录名（旧版本写入 / 手工改 storage）必须规范化为 auto：
// 否则会 fetch 一个不存在的语言包（404 + 控制台报错），并把脏值写进 <html lang>。
t("popup.js 启动时把非法 uiLang 规范化为 auto",
  /UI_LANGS\.indexOf\(val\)\s*>=\s*0\s*\?\s*val\s*:\s*"auto"/.test(popupJs));
t("popup.js loadUiPack 拒绝非白名单目录名（不发 404 请求）",
  /function loadUiPack\(lang\)[\s\S]{0,260}UI_LANGS\.indexOf\(lang\)\s*<\s*0/.test(popupJs));
t("content.js applyUiLang 把非法 uiLang 规范化为 auto",
  /UI_LANGS\.indexOf\(value\)\s*<\s*0\s*\?\s*"auto"\s*:\s*value/.test(contentJs));
t("content.js loadUiPack 拒绝非白名单目录名（不发 404 请求）",
  /function loadUiPack\(lang\)[\s\S]{0,200}UI_LANGS\.indexOf\(lang\)\s*<\s*0/.test(contentJs));

// 非中文目标语言且关闭在线兜底时，要给出明确提示而不是空白
t("content.js 非中文 + 关闭在线兜底有明确提示",
  /tt\("targetNeedsOnline"/.test(contentJs) && !!en.targetNeedsOnline);

console.log("\n  通过 " + pass + " / " + (pass + fail));
process.exit(fail ? 1 : 0);
