/**
 * 取词能力测试（Intl.Segmenter 多语言取词）。
 *
 * 覆盖两类问题：
 *   1. 行为：中日韩/泰文等无空格语言的词边界必须由 Segmenter 切分，
 *      日语的「効率」不能变成整句、韩语不能吞掉整段；
 *      英文的 don't / well-known 仍保持一个词（老行为不能回退）。
 *   2. 契约：源语言必须透传到在线通道的 sl / langpair 与 TTS 语言，
 *      否则俄语/日语词会被当成英文翻译。
 *
 * 运行：node test-segmenter.js
 */
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log("  ✓ " + n); } else { fail++; console.log("  ✗ " + n + (x ? " → " + x : "")); } };

console.log("=".repeat(58));
console.log("取词能力测试（Intl.Segmenter / 多语言）");
console.log("=".repeat(58));

const contentSrc = fs.readFileSync(path.join(DIR, "content.js"), "utf8");
const bgSrc = fs.readFileSync(path.join(DIR, "background.js"), "utf8");

// ---------- 从源码提取函数（与其它套件同一套路，避免双份实现）----------
function extractFn(src, name) {
  const i = src.indexOf("function " + name + "(");
  if (i < 0) return "";
  let depth = 0;
  const start = src.indexOf("{", i);
  let j = start;
  for (; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") { depth--; if (!depth) { j++; break; } }
  }
  return src.slice(i, j);
}

// 常量：正则字面量跨行，用结束标记截取
function extractConst(src, name, endMark) {
  const i = src.indexOf("const " + name);
  if (i < 0) return "";
  const j = src.indexOf(endMark, i);
  return j < 0 ? "" : src.slice(i, j + endMark.length);
}

const consts = [
  extractConst(contentSrc, "NON_SPACED_SCRIPT", "/u;"),
  extractConst(contentSrc, "MAX_WORD_LEN", "45;"),
  extractConst(contentSrc, "SEG_WINDOW", "64;"),
  extractConst(contentSrc, "segmenterCache", "new Map();"),
].join("\n");

const fns = ["isWordChar", "detectSource", "segmenterFor", "segmentWordAt"]
  .map(n => extractFn(contentSrc, n)).join("\n");

const code = consts + "\n" + fns + "\nreturn { isWordChar, detectSource, segmentWordAt, segmenterFor };";

/** 造一个运行环境；lang 模拟页面 <html lang>；intl 可注入缺失 Segmenter 的 Intl */
function makeApi(lang, intl) {
  const doc = { documentElement: { lang: lang || "" } };
  const nav = { language: lang || "" };
  const fn = intl === undefined
    ? new Function("document", "navigator", code)
    : new Function("document", "navigator", "Intl", code);
  return intl === undefined ? fn(doc, nav) : fn(doc, nav, intl);
}

// ---------- 1. 字符判定 ----------
console.log("\n【1】字符判定");
const api = makeApi("en");
t("拉丁字母算词内字符", api.isWordChar("a") && api.isWordChar("Z"));
t("西里尔/希腊/阿拉伯字母算词内字符",
  api.isWordChar("я") && api.isWordChar("Ω") && api.isWordChar("ك"));
t("撇号与连字符算词内字符（don't / well-known）",
  api.isWordChar("'") && api.isWordChar("-") && api.isWordChar("\u2019"));
t("汉字/假名/谚文/泰文不算「空格分词」字符",
  !api.isWordChar("效") && !api.isWordChar("の") && !api.isWordChar("한") && !api.isWordChar("ก"));
t("数字不算词内字符（保持旧行为）", !api.isWordChar("1"));

// ---------- 2. 源语言判定 ----------
console.log("\n【2】源语言判定");
const en = makeApi("en-US");
t("英文 → en", en.detectSource("efficiency") === "en");
t("俄文 → ru", en.detectSource("эффективность") === "ru");
t("希腊文 → el", en.detectSource("αποτελεσματικότητα") === "el");
t("阿拉伯文 → ar", en.detectSource("كفاءة") === "ar");
t("希伯来文 → he", en.detectSource("יעילות") === "he");
t("泰文 → th", en.detectSource("ประสิทธิภาพ") === "th");
t("韩文 → ko", en.detectSource("환경") === "ko");
t("含假名的日文 → ja", en.detectSource("効率的な") === "ja" && en.detectSource("これ") === "ja");
t("纯汉字 + 页面 lang=ja → ja", makeApi("ja").detectSource("効率") === "ja");
t("纯汉字 + 页面 lang=zh-CN → zh", makeApi("zh-CN").detectSource("効率") === "zh");

// ---------- 3. 分词取词 ----------
console.log("\n【3】Intl.Segmenter 分词");
const ja = makeApi("ja");
const jaText = "これは効率の良い方法です。";
{
  const at = jaText.indexOf("効");
  const r = ja.segmentWordAt(jaText, at);
  t("日语：光标在「効」上取到「効率」", !!r && r.word === "効率", r && r.word);
  t("日语：返回的 start/end 与原文切片一致",
    !!r && jaText.slice(r.start, r.end) === "効率", r && (r.start + "-" + r.end));
}
{
  const r = ja.segmentWordAt(jaText, jaText.indexOf("の"));
  t("日语：助词「の」可单独取到", !!r && r.word === "の", r && r.word);
}
{
  const r = ja.segmentWordAt(jaText, jaText.indexOf("。"));
  t("日语：光标落在句号上时回退取最近的词", !!r && r.word === "です", r && r.word);
}
{
  const r = ja.segmentWordAt(jaText, 0);
  t("日语：偏移 0 取到句首词", !!r && r.word === "これ", r && r.word);
}

const koText = "환경이 효율적인 협상을 요구합니다";
{
  const r = makeApi("ko").segmentWordAt(koText, koText.indexOf("효율"));
  t("韩语：按语节取到「효율적인」", !!r && r.word === "효율적인", r && r.word);
}

const ruText = "эффективность важна для бизнеса";
{
  const r = makeApi("ru").segmentWordAt(ruText, ruText.indexOf("важна"));
  t("俄语：取到完整单词「важна」", !!r && r.word === "важна", r && r.word);
}

const thText = "ประสิทธิภาพเป็นสิ่งสำคัญ";
{
  const r = makeApi("th").segmentWordAt(thText, 3);
  t("泰语：取到词段而非整句", !!r && r.word.length >= 2 && r.word.length < thText.length, r && r.word);
}

// 长文本 + 窗口切片：光标在中间时必须定位到「含光标的词段」。
// 具体切到「効率」还是「効率的」取决于 ICU 词典版本，这里只断言不变量：
// 词段包含光标、偏移能还原原文、长度合理（不是整句）。
{
  const longJa = "これはテストです。".repeat(20) + "効率的な方法" + "、それは良い。".repeat(20);
  const at = longJa.indexOf("効率的") + 1;
  const r = makeApi("ja").segmentWordAt(longJa, at);
  t("长文本：窗口切片后定位到含光标的词段",
    !!r && r.word.length > 0 && r.word.length <= 6, r && r.word);
  t("长文本：偏移可还原原文且覆盖光标",
    !!r && longJa.slice(r.start, r.end) === r.word && r.start <= at && at < r.end,
    r && (r.start + "-" + r.end));
}

// 纯标点 / 无字母 → 不取词
{
  const r = ja.segmentWordAt("。。、、", 1);
  t("纯标点不取词", r === null, JSON.stringify(r));
}
{
  const r = ja.segmentWordAt("", 0);
  t("空文本不取词", r === null);
}

// 浏览器缺少 Intl.Segmenter（极老内核）→ 优雅降级为不取词，而不是报错
{
  const noSeg = makeApi("ja", { NumberFormat: Intl.NumberFormat });
  let crashed = false, r = null;
  try { r = noSeg.segmentWordAt(jaText, 1); } catch (_) { crashed = true; }
  t("缺少 Intl.Segmenter 时优雅降级（不抛错、不取词）", !crashed && r === null);
}

// Segmenter 构造缓存：同一语言只建一次
{
  const cacheApi = makeApi("ja");
  const s1 = cacheApi.segmenterFor("ja");
  const s2 = cacheApi.segmenterFor("ja");
  t("Segmenter 按语言缓存复用", !!s1 && s1 === s2);
}

// ---------- 4. 源码契约 ----------
console.log("\n【4】源码契约");
t("content.js 使用 Intl.Segmenter（granularity: word）",
  /new Intl\.Segmenter\(locale,\s*\{\s*granularity:\s*"word"\s*\}\)/.test(contentSrc));
t("content.js 声明了无空格文字集合", /const NON_SPACED_SCRIPT\s*=/.test(contentSrc));
t("content.js 取词结果带 source", /source:\s*detectSource\(/.test(contentSrc));
t("wordAtPoint 非拉丁分支返回 Segmenter 结果",
  /segmentWordAt\(text,\s*offset\)[\s\S]{0,400}source:\s*detectSource/.test(contentSrc));
t("离线词库只在「源语言英语 + 目标语言有语言对」时使用",
  /function hasOfflinePair\(source\)[\s\S]{0,160}source === "en"/.test(contentSrc) &&
  /hasOfflinePair\(source\)[\s\S]{0,140}requestLocal/.test(contentSrc));
t("在线请求透传 source（普通取词）",
  /type: "HT_TRANSLATE",[\s\S]{0,160}source: source/.test(contentSrc));
t("在线请求透传 source（选段）",
  /selEndInFull:[\s\S]{0,220}source: detectSource/.test(contentSrc));
t("TTS 请求透传 source", /type: "HT_TTS",[\s\S]{0,120}source: detectSource/.test(contentSrc));
t("shadow 文本探测接受任意文字（\\p{L}）", /if \(!value \|\| !\/\\p\{L\}\/u\.test\(value\)\) continue;/.test(contentSrc));

t("background.js 有源语言白名单", /const SOURCE_LANGS\s*=\s*\[[^\]]+\]/.test(bgSrc));
t("background.js 有 normalizeSource 归一化", /function normalizeSource\(raw\)/.test(bgSrc));
t("Google 通道使用 source 作为 sl", /sl=" \+ encodeURIComponent\(source\)/.test(bgSrc));
t("MyMemory 通道使用 source|target", /langpair=" \+\s*encodeURIComponent\(source\) \+ "\|"/.test(bgSrc));
t("在线缓存键含源语言", /const key = word \+ "\\u0000" \+ source \+ "\\u0000" \+ target;/.test(bgSrc));
t("TTS 按源语言选择发音语言", /lang:\s*TTS_LANG\[normalizeSource\(msg\.source\)\]/.test(bgSrc));

// normalizeSource 行为：非法值回落 en、带地区码取主语言
function extractAll(src, pat) { const m = src.match(pat); return m ? m[0] : ""; }
const srcConsts = [
  extractConst(bgSrc, "SOURCE_LANGS", "];"),
  extractConst(bgSrc, "DEFAULT_SOURCE", '"en";'),
  extractFn(bgSrc, "normalizeSource"),
].join("\n");
let normalizeSource = null;
try { normalizeSource = new Function(srcConsts + "\nreturn normalizeSource;")(); } catch (_) {}
t("normalizeSource 可提取执行", typeof normalizeSource === "function");
if (typeof normalizeSource === "function") {
  t("normalizeSource：ru-RU → ru", normalizeSource("ru-RU") === "ru");
  t("normalizeSource：ja_JP → ja", normalizeSource("ja_JP") === "ja");
  t("normalizeSource：未知值回落 en", normalizeSource("klingon") === "en");
  t("normalizeSource：空值回落 en", normalizeSource("") === "en");
}

console.log("\n  通过 " + pass + " / " + (pass + fail));
process.exit(fail ? 1 : 0);
