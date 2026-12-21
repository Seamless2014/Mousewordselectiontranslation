/**
 * 国际化一致性校验。
 *
 * 出海第一道门槛是界面双语化：manifest、popup 静态文案、popup 运行时文案
 * 都必须同时存在于 en 与 zh_CN。任何一侧缺 key 都会在对应语言下显示成
 * 「__MSG_xxx__」或空串，所以用测试把这条约束锁死。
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

// --- 1. 语言包完整性与对称性 ---
let en = null, zh = null;
try { en = readJson(path.join(DIR, "_locales", "en", "messages.json")); } catch (e) {}
try { zh = readJson(path.join(DIR, "_locales", "zh_CN", "messages.json")); } catch (e) {}

t("存在 _locales/en/messages.json 且为合法 JSON", !!en);
t("存在 _locales/zh_CN/messages.json 且为合法 JSON", !!zh);

const enKeys = en ? Object.keys(en).sort() : [];
const zhKeys = zh ? Object.keys(zh).sort() : [];
t("两种语言的 key 数量一致", enKeys.length > 0 && enKeys.length === zhKeys.length,
  enKeys.length + " vs " + zhKeys.length);
t("两种语言的 key 集合完全一致",
  enKeys.join("\u0000") === zhKeys.join("\u0000"),
  enKeys.filter(k => zhKeys.indexOf(k) < 0).join(", ") || "zh 侧缺失");

const emptyMsg = [];
for (const k of enKeys) {
  if (!en[k] || typeof en[k].message !== "string" || !en[k].message.trim()) emptyMsg.push("en:" + k);
  if (!zh[k] || typeof zh[k].message !== "string" || !zh[k].message.trim()) emptyMsg.push("zh:" + k);
}
t("所有文案均为非空字符串", emptyMsg.length === 0, emptyMsg.join(", "));

// --- 2. 占位符自洽 ---
// 消息里出现 $NAME$ 必须在 placeholders 中声明，否则 Chrome 会原样输出。
const badPlaceholder = [];
for (const [lang, pack] of [["en", en], ["zh", zh]]) {
  for (const k of Object.keys(pack || {})) {
    const msg = pack[k].message || "";
    const used = (msg.match(/\$[A-Z_]+\$/g) || []).map(s => s.slice(1, -1).toLowerCase());
    const declared = Object.keys(pack[k].placeholders || {}).map(s => s.toLowerCase());
    for (const u of used) if (declared.indexOf(u) < 0) badPlaceholder.push(lang + ":" + k + "($" + u + ")");
  }
}
t("占位符均有声明", badPlaceholder.length === 0, badPlaceholder.join(", "));

// --- 3. manifest 接入 ---
const manifest = readJson(path.join(DIR, "manifest.json"));
t("manifest 声明 default_locale=en", manifest.default_locale === "en");
t("name 使用 __MSG_extName__", manifest.name === "__MSG_extName__");
t("description 使用 __MSG_extDesc__", manifest.description === "__MSG_extDesc__");
t("action 标题已国际化", manifest.action && manifest.action.default_title === "__MSG_extName__");
t("快捷键描述已国际化",
  manifest.commands && manifest.commands["toggle-hover-translate"] &&
  manifest.commands["toggle-hover-translate"].description === "__MSG_cmdToggle__");

// --- 4. popup.html 中的 data-i18n 必须存在 ---
// Chrome 不会替换 HTML 里的 __MSG__（真机实测原样输出），因此界面文案
// 统一用 data-i18n / data-i18n-title 标记，由 popup.js 运行时注入。
const html = fs.readFileSync(path.join(DIR, "popup.html"), "utf8");
t("popup.html 不再使用 __MSG__ 占位符", !/__MSG_/.test(html));
const htmlKeys = Array.from(new Set(
  (html.match(/data-i18n(?:-title)?="([A-Za-z0-9_]+)"/g) || [])
    .map(s => s.replace(/^data-i18n(?:-title)?="/, "").replace(/"$/, ""))
));
const missHtml = htmlKeys.filter(k => !en[k] || !zh[k]);
t("popup.html 标记的 " + htmlKeys.length + " 个 key 均存在",
  htmlKeys.length > 0 && missHtml.length === 0, missHtml.join(", "));

// --- 5. popup.js 中 t("key") 的 key 必须存在 ---
const popupJs = fs.readFileSync(path.join(DIR, "popup.js"), "utf8");
const jsKeys = Array.from(new Set((popupJs.match(/\bt\("([A-Za-z0-9_]+)"/g) || [])
  .map(s => s.slice(3, -1))));
const missJs = jsKeys.filter(k => !en[k] || !zh[k]);
t("popup.js 引用的 " + jsKeys.length + " 个 key 均存在", jsKeys.length > 0 && missJs.length === 0,
  missJs.join(", "));

// --- 5b. content.js 中 tt("key") 的 key 必须存在（气泡文案） ---
const contentJs = fs.readFileSync(path.join(DIR, "content.js"), "utf8");
const contentKeys = Array.from(new Set((contentJs.match(/\btt\("([A-Za-z0-9_]+)"/g) || [])
  .map(s => s.replace(/^tt\("/, "").replace(/"$/, ""))));
const missContent = contentKeys.filter(k => !en[k] || !zh[k]);
t("content.js 引用的 " + contentKeys.length + " 个 key 均存在",
  contentKeys.length > 0 && missContent.length === 0, missContent.join(", "));
t("气泡角标已国际化（不再直接拼接中文字面量）",
  /tt\("badgeLocal"/.test(contentJs) && !/="本地词库"/.test(contentJs));

// --- 6. 关键界面文案已不再硬编码中文 ---
// 先剔除 <style> 与 HTML 注释：样式表与注释里的中文说明是允许的，
// 只校验真正渲染到界面的标记。
const htmlNoComment = html
  .replace(/<style[\s\S]*?<\/style>/gi, "")
  .replace(/<!--[\s\S]*?-->/g, "");
const hardcoded = ["在此站点停用", "在线兜底翻译", "生词本", "显示悬浮球"];
t("popup.html 关键标签已改为 i18n", hardcoded.every(s => htmlNoComment.indexOf(s) < 0));

console.log("\n  通过 " + pass + " / " + (pass + fail));
process.exit(fail ? 1 : 0);
