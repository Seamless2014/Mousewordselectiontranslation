/**
 * 边界场景与消息契约校验（开发自测，无依赖）。
 *
 * 覆盖改造后（v1.2.0 词库归后台）容易被忽略、但线上真会遇到的路径：
 *   1. 内容脚本侧：超时兜底、lastError 处理、扩展上下文失效的 try/catch、
 *      异步响应竞态（reqSeq）、未 await 的 rejection 是否被吞掉
 *   2. 后台消息契约：HT_LOOKUP / HT_DICT_INFO 必须**同步**响应、
 *      HT_TRANSLATE 必须返回 true（异步通道）、未知类型不得返回 true（悬挂回调）
 *   3. 词库缺失（importScripts 目标不存在）时后台仍能加载并优雅降级
 *   4. popup 在后台未就绪时的降级显示
 *
 * 运行：node test-edge.js
 */
const fs = require("fs"), path = require("path"), vm = require("vm");
const DIR = __dirname;
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log("  ✓ " + n); } else { fail++; console.log("  ✗ " + n + (x ? " → " + x : "")); } };

console.log("=".repeat(58));
console.log("边界场景与消息契约校验");
console.log("=".repeat(58));

// --- 1. 后台懒加载：sendMessage 在 worker 未就绪时的降级 ---
const contentSrc = fs.readFileSync(path.join(DIR, "content.js"), "utf8");
t("content.js 有 LOCAL_LOOKUP_TIMEOUT 超时兜底", /LOCAL_LOOKUP_TIMEOUT\s*=\s*\d+/.test(contentSrc));
t("content.js requestLocal 对 lastError 有处理", /chrome\.runtime\.lastError/.test(contentSrc));
t("content.js requestLocal 有 try/catch（扩展失效场景）",
  /function\s+requestLocal[\s\S]{0,1500}catch\s*\(/.test(contentSrc));
t("content.js translateWord 已改为 async", /async\s+function\s+translateWord/.test(contentSrc));
t("content.js 用 reqSeq 丢弃过期异步响应",
  /seq\s*!==\s*state\.reqSeq/.test(contentSrc));
t("content.js attemptTranslate 吞掉 translateWord 的 rejection",
  /translateWord\(hit\.word,\s*phrases(?:,\s*hit\.source)?\)\.catch/.test(contentSrc));

// --- 2. 后台消息契约 ---
const bgSrc = fs.readFileSync(path.join(DIR, "background.js"), "utf8");
const dictLookupSrc = fs.readFileSync(path.join(DIR, "dict-lookup.js"), "utf8");
const sandbox = { console, setTimeout, clearTimeout, Promise, Map, Set, Object, Array, String, Number, Error, JSON };
vm.createContext(sandbox);
let handler = null;
sandbox.importScripts = function () {
  Array.prototype.slice.call(arguments).forEach(n =>
    vm.runInContext(fs.readFileSync(path.join(DIR, n), "utf8"), sandbox, { filename: n }));
};
sandbox.chrome = {
  runtime: { lastError: null, onMessage: { addListener(f) { handler = f; } }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
  contextMenus: { removeAll(cb) { cb && cb(); }, create() {}, onClicked: { addListener() {} } },
  commands: { onCommand: { addListener() {} } },
  tabs: { query(q, cb) { cb && cb([]); }, sendMessage(i, m, cb) { cb && cb(); } },
  storage: { sync: { get(d, cb) { cb && cb(d); }, set(p, cb) { cb && cb(); } } },
};
sandbox.fetch = () => Promise.reject(new Error("offline"));
sandbox.AbortController = function () { this.signal = {}; this.abort = function () {}; };
vm.runInContext(bgSrc, sandbox, { filename: "background.js" });

// 同步调用封装：模拟 chrome.runtime.sendMessage 的同步响应路径
function sendSync(msg) {
  let out;
  handler(msg, {}, r => { out = r; });
  return out;
}

t("HT_LOOKUP 不返回 true（同步响应，避免无谓的异步通道）",
  handler({ type: "HT_LOOKUP", word: "efficiency" }, {}, () => {}) !== true);
t("HT_LOOKUP 返回渲染就绪结构", (() => {
  const r = sendSync({ type: "HT_LOOKUP", word: "efficiency" });
  return r && r.ok && r.found && r.result && r.result.source === "local" && Array.isArray(r.result.groups);
})());
t("HT_DICT_INFO 同步返回", (() => {
  const r = sendSync({ type: "HT_DICT_INFO" });
  // v1.3.0 起 total 含词组，且新增 words 字段（单词合计）
  return r && r.ok === true && r.total > 0 &&
    r.total === r.words + r.phrase &&
    r.words === r.core + r.extra;
})());
t("HT_TRANSLATE 仍返回 true（异步响应契约保持）",
  handler({ type: "HT_TRANSLATE", word: "test" }, {}, () => {}) === true);
t("未知类型不返回 true（避免悬挂回调）",
  handler({ type: "HT_UNKNOWN_XYZ" }, {}, () => {}) !== true);
t("无 type 字段不抛错",
  (() => { try { handler({}, {}, () => {}); return true; } catch (e) { return false; } })());

// --- 2b. 词组查询契约（v1.3.0）---
t("词组查询未收录时不抛错",
  (() => { const r = sendSync({ type: "HT_LOOKUP", word: "zzzzq", phrase: "zzzz qqq" });
    return r && r.ok === true && r.found === false; })());
t("phrase 为 null/undefined 时不影响单词查询",
  (() => {
    const a = sendSync({ type: "HT_LOOKUP", word: "efficiency", phrase: null });
    const b = sendSync({ type: "HT_LOOKUP", word: "efficiency", phrase: undefined });
    return a && a.found && b && b.found;
  })());
t("phrase 为非字符串（数字/对象）时不抛错",
  (() => {
    try {
      sendSync({ type: "HT_LOOKUP", word: "efficiency", phrase: 123 });
      sendSync({ type: "HT_LOOKUP", word: "efficiency", phrase: {} });
      return true;
    } catch (e) { return false; }
  })());
t("超长 phrase 不拖慢查询（长度上限守卫）",
  (() => {
    const long = new Array(60).join("word ");
    const r = sendSync({ type: "HT_LOOKUP", word: "zzzzq", phrase: long });
    return r && r.found === false;
  })());
t("content.js 有词组候选生成函数 phraseCandidates",
  /function\s+phraseCandidates\s*\(/.test(contentSrc));
t("content.js 有相邻词收集函数 neighborWords",
  /function\s+neighborWords\s*\(/.test(contentSrc));
t("content.js 词组候选有词数上限守卫",
  /PHRASE_MAX_WORDS\s*=\s*\d+/.test(contentSrc));
t("content.js 词组扩展不跨越标点（只认空格）",
  /function\s+isPhraseSpace[\s\S]{0,200}ch\s*===\s*" "/.test(contentSrc));
t("content.js wordAtPoint 返回 phrases 数组",
  /phrases:\s*phraseCandidates\(/.test(contentSrc));
t("content.js 去重键为「单词 + 最长候选」",
  /const\s+ck\s*=\s*w\s*\+\s*"\\u0000"/.test(contentSrc));
t("content.js 缓存键与去重键一致",
  /const\s+key\s*=\s*state\.targetLang\s*\+\s*"\\u0000"\s*\+\s*rawWord\.toLowerCase\(\)\s*\+\s*"\\u0000"/.test(contentSrc));
t("content.js 缓存键含目标语言（切换语言后不读旧缓存）",
  /const\s+key\s*=\s*state\.targetLang\s*\+/.test(contentSrc) &&
  /const\s+key\s*=\s*state\.targetLang\s*\+\s*"\\u0000"\s*\+\s*ck/.test(contentSrc));
t("content.js 气泡角标区分词组来源",
  /tier\s*===\s*"phrase"\s*\?\s*tt\("badgePhrase"/.test(contentSrc));
t("background.js 分层优先：core 单词直接胜出",
  /wordHit\.tier\s*===\s*"core"[\s\S]{0,200}pairResult\(wordHit,\s*pairKey\)/.test(bgSrc));
t("background.js 分层优先：词组按候选顺序命中即止",
  /for\s*\(const\s+p\s+of\s+list\)[\s\S]{0,400}phraseHit[\s\S]{0,120}return/.test(bgSrc));
t("background.js 词组全未命中时回落 extra 单词",
  /if\s*\(wordHit\)\s*return\s*\{\s*ok:\s*true,\s*found:\s*true/.test(bgSrc));
t("background.js importScripts 先加载语言对注册表，再加载词库与查询模块",
  /importScripts\("dict-pairs\.js",\s*"dict\.js",\s*"dict-extra\.js",\s*"dict-phrase\.js",\s*"dict-lookup\.js"\)/.test(bgSrc));
t("dict-phrase.js 缺失时不影响单词查询（DICT_READY 兜底）",
  /typeof\s+DICT_PHRASE\s*===\s*"object"/.test(bgSrc));
t("dict-lookup.js 词组缺失时优雅降级",
  /const P = phraseDict \|\| \(typeof DICT_PHRASE === "undefined" \? null : DICT_PHRASE\)/.test(dictLookupSrc));

// --- 3. 词库缺失时的降级（无 dict.js）---
const sb2 = { console, setTimeout, clearTimeout, Promise, Map, Set, Object, Array, String, Number, Error, JSON };
vm.createContext(sb2);
let h2 = null;
sb2.importScripts = function () { /* 全部缺失 */ };
sb2.chrome = {
  runtime: { lastError: null, onMessage: { addListener(f) { h2 = f; } }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
  contextMenus: { removeAll(cb) { cb && cb(); }, create() {}, onClicked: { addListener() {} } },
  commands: { onCommand: { addListener() {} } },
  tabs: { query(q, cb) { cb && cb([]); }, sendMessage(i, m, cb) { cb && cb(); } },
  storage: { sync: { get(d, cb) { cb && cb(d); }, set(p, cb) { cb && cb(); } } },
};
sb2.fetch = () => Promise.reject(new Error("offline"));
sb2.AbortController = function () { this.signal = {}; this.abort = function () {}; };
let loaded2 = true;
try { vm.runInContext(bgSrc, sb2, { filename: "bg-nodict.js" }); } catch (e) { loaded2 = false; }
t("词库全部缺失时 background.js 仍能加载（不崩溃）", loaded2);
if (loaded2 && h2) {
  let r2;
  h2({ type: "HT_LOOKUP", word: "efficiency" }, {}, r => { r2 = r; });
  t("词库缺失时查词优雅降级为 found:false", r2 && r2.found === false && r2.reason === "dict-unavailable");
  let r3;
  h2({ type: "HT_DICT_INFO" }, {}, r => { r3 = r; });
  t("词库缺失时 HT_DICT_INFO 报告 ok:false", r3 && r3.ok === false);
}

// --- 4. popup 契约 ---
const popupJs = fs.readFileSync(path.join(DIR, "popup.js"), "utf8");
t("popup.js 对 HT_DICT_INFO 失败有降级显示", /未加载/.test(popupJs));
t("popup.js 用 try/catch 包裹 sendMessage", /try\s*\{[\s\S]{0,400}HT_DICT_INFO/.test(popupJs));

// --- 5. 在线失败重试与通道冷却（v1.2.1）---
// 场景：国内网络下在线通道经常在 700ms 边缘抖动，之前一次失败就报
// 「翻译服务暂时不可用」，再悬停又正常。现在内容脚本失败后静默重试一次
// （后台放宽超时），后台另带通道冷却，避免陪不可达通道反复耗到超时。
t("content.js 失败后静默重试一次（requestOnline 递归 + isRetry 标记）",
  /function\s+requestOnline\s*\([^)]*isRetry[\s\S]{0,1400}requestOnline\(rawWord,\s*seq,\s*true,\s*cacheKey(?:,\s*source)?\)/.test(contentSrc));
t("重试请求带 extended 标记（让后台放宽超时预算）",
  /extended:\s*isRetry\s*===\s*true/.test(contentSrc));
t("重试期间显示「重试中」加载态而非报错", /重试中/.test(contentSrc));
t("background 支持 extended 超时预算（RETRY_CHANNEL_TIMEOUT / RETRY_TOTAL_TIMEOUT）",
  /RETRY_CHANNEL_TIMEOUT\s*=\s*\d+[\s\S]*?RETRY_TOTAL_TIMEOUT\s*=\s*\d+/.test(bgSrc));
t("HT_TRANSLATE 透传 extended 标记", /extended:\s*msg\.extended\s*===\s*true/.test(bgSrc));
t("background 有通道健康记忆（连续失败进入冷却）",
  /channelHealth[\s\S]*cooldownUntil/.test(bgSrc) && /CHANNEL_COOLDOWN_MS\s*=\s*\d+/.test(bgSrc));
t("通道成功时重置健康计数", /function\s+noteChannelSuccess[\s\S]{0,200}fails:\s*0/.test(bgSrc));
t("词典拆词支持连字符合成词（lookupCompound）", /function\s+lookupCompound/.test(dictLookupSrc));
t("拆词失败（任一段未命中）不硬凑、维持在线兜底", /if\s*\(!h\)\s*return\s*null;\s*\/\/ 任一段未命中/.test(dictLookupSrc));

// --- 6. 内容侧缓存 LRU（v1.4.1）---
// 场景：长时间挂着的长文档里查词量线性增长，旧实现 state.cache 只增不减。
// 现在引入 cacheGet/cacheSet（与后台同一套语义）：命中移到末尾、写入超上限淘汰最旧。
t("content.js 有内容侧缓存上限常量 CACHE_MAX", /const\s+CACHE_MAX\s*=\s*\d+/.test(contentSrc));
t("content.js cacheGet 命中后移到末尾（LRU）",
  /function\s+cacheGet[\s\S]{0,200}state\.cache\.delete\(key\)[\s\S]{0,80}state\.cache\.set\(key,\s*v\)/.test(contentSrc));
t("content.js cacheSet 超上限淘汰最旧一条",
  /function\s+cacheSet[\s\S]{0,300}state\.cache\.size\s*>\s*CACHE_MAX[\s\S]{0,120}cache\.keys\(\)\.next\(\)\.value/.test(contentSrc));
t("content.js 业务读写统一走 cacheGet/cacheSet（state.cache.set 仅出现在辅助函数内）",
  (contentSrc.match(/state\.cache\.set\(/g) || []).length === 2 &&
  (contentSrc.match(/state\.cache\.get\(/g) || []).length === 1);
t("content.js hoverDelay 读取时同时夹上下限（80–900ms）",
  /Math\.min\(\s*900\s*,\s*Math\.max\(\s*80\s*,\s*Number\([^)]*\)\s*\|\|\s*320\s*\)\s*\)/.test(contentSrc));

console.log("\n通过 " + pass + " / " + (pass + fail));
process.exit(fail === 0 ? 0 : 1);
