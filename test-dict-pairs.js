/**
 * 离线词库语言对分片测试（v1.7.0）。
 *
 * 设计目标：
 *   1. 按需加载：EN→EN 首次以英文为目标查词时才 fetch 词库 JSON，之后复用；
 *      EN→JA 这类没有词库的目标直接 no-pair（走在线）。
 *   2. 同步语义不被破坏：EN→ZH 仍同步返回（全部既有测试与体验不变），
 *      只有懒加载语言对首次查词是异步。
 *   3. 同一套查询逻辑服务多语言对：lookupInPair 不依赖全局词库；
 *      EN→EN 没有精选层也能命中，词形还原与合成词拆词照常工作。
 *   4. 数据可用：dict-en-en.json 由 ECDICT 英文释义生成，条数与质量达标。
 *
 * 运行：node test-dict-pairs.js
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DIR = __dirname;
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log("  ✓ " + n); } else { fail++; console.log("  ✗ " + n + (x ? " → " + x : "")); } };

console.log("=".repeat(58));
console.log("离线词库语言对分片测试");
console.log("=".repeat(58));

const bgSrc = fs.readFileSync(path.join(DIR, "background.js"), "utf8");
const contentSrc = fs.readFileSync(path.join(DIR, "content.js"), "utf8");
const dictLookupSrc = fs.readFileSync(path.join(DIR, "dict-lookup.js"), "utf8");
const pairsSrc = fs.readFileSync(path.join(DIR, "dict-pairs.js"), "utf8");
const dictPath = path.join(DIR, "dict-en-en.json");

(async () => {
  // ---------- 1. 注册表与数据文件 ----------
  console.log("\n【1】注册表与数据文件");
  t("dict-pairs.js 登记 en_zh / en_en 两个语言对",
    /en_zh:\s*\{\s*files:\s*\[[^\]]*dict\.js/.test(pairsSrc) &&
    /en_en:\s*\{\s*url:\s*"dict-en-en\.json"/.test(pairsSrc));
  t("EN→EN 用 JSON + fetch 懒加载（MV3 不允许延迟 importScripts）",
    /chrome\.runtime\.getURL\(p\.url\)/.test(pairsSrc) && /res\.json\(\)/.test(pairsSrc) &&
    !/importScripts\.apply/.test(pairsSrc));
  t("dict-en-en.json 存在", fs.existsSync(dictPath));
  t("词库文件体积受控（< 4 MB）",
    fs.statSync(dictPath).size < 4 * 1024 * 1024,
    (fs.statSync(dictPath).size / 1048576).toFixed(1) + " MB");
  t("构建脚本保留 ECDICT 与 MIT 许可声明",
    /ECDICT/.test(fs.readFileSync(path.join(DIR, "build-dict-en-en.py"), "utf8")) &&
    /MIT License/.test(fs.readFileSync(path.join(DIR, "build-dict-en-en.py"), "utf8")));
  t("content.js 声明的可用目标语言与注册表一致（中/英）",
    /const OFFLINE_TARGETS = \["zh-CN", "en"\]/.test(contentSrc));

  // ---------- 2. 查询模块去全局化 ----------
  console.log("\n【2】查询模块");
  t("lookupInPair 接收 (core, extra, phrase, word) 四个参数",
    /function lookupInPair\(coreDict, extraDict, phraseDict, rawWord\)/.test(dictLookupSrc));
  t("lookupLocal 仍保留为 EN→ZH 兼容入口",
    /function lookupLocal\(rawWord\)[\s\S]{0,320}return lookupInPair\(core, extra, phrase, rawWord\)/.test(dictLookupSrc));
  t("连字符合成词在语言对内部递归（不回到全局词库）",
    /lookupCompound\(w, p => lookupInPair\(coreDict, extraDict, phraseDict, p\)\)/.test(dictLookupSrc));

  // ---------- 3. 词库数据质量 ----------
  console.log("\n【3】EN→EN 数据质量");
  const raw = JSON.parse(fs.readFileSync(dictPath, "utf8"));
  t("带溯源元信息（ECDICT / MIT / 条数）",
    raw._meta && raw._meta.license === "MIT License" && raw._meta.source === "ECDICT" &&
    raw._meta.count === 22000, JSON.stringify(raw._meta));
  const EN = Object.assign({}, raw);
  delete EN._meta;
  const keys = Object.keys(EN);
  t("词条数 ≥ 20000", keys.length >= 20000, String(keys.length));
  for (const w of ["efficiency", "manuscript", "algorithm", "the", "although"]) {
    t("收录高频词「" + w + "」且释义非空", !!(EN[w] && EN[w].t), EN[w] ? EN[w].t.slice(0, 40) : "缺失");
  }
  t("释义为英文（efficiency 含英文描述）",
    !!EN.efficiency && /output|input|skillfulness/i.test(EN.efficiency.t));
  t("带词性与音标（efficiency）",
    EN.efficiency.p === "n" && /\S/.test(EN.efficiency.k || ""));
  const cjkWords = keys.filter(k => /[\u4e00-\u9fff]/.test(EN[k].t || ""));
  t("释义中没有混入中文", cjkWords.length === 0, cjkWords.slice(0, 3).join(","));
  t("释义没有残留换行（多义项用 ； 分隔）",
    keys.slice(0, 3000).every(k => !/\n/.test(EN[k].t)));
  const badKeys = keys.filter(k => !/^[a-z][a-z'-]*$/.test(k));
  t("键全部是小写英文（可被取词流程命中）", badKeys.length === 0, badKeys.slice(0, 3).join(","));

  // ---------- 4. 注册表行为（独立上下文）----------
  console.log("\n【4】注册表行为");
  function makePairsCtx(okFetch) {
    const ctx = {};
    vm.createContext(ctx);
    ctx.console = console;
    const fetches = [];
    ctx.chrome = { runtime: { getURL: p => "chrome-extension://test/" + p } };
    ctx.fetch = function (url) {
      fetches.push(url);
      if (!okFetch) return Promise.resolve({ ok: false, status: 404, json: async () => null });
      return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(dictPath, "utf8")) });
    };
    vm.runInContext(pairsSrc, ctx, { filename: "dict-pairs.js" });
    return { ctx, fetches };
  }
  {
    const { ctx, fetches } = makePairsCtx(true);
    t("dictPairKey：en + zh-CN → en_zh", ctx.dictPairKey("en", "zh-CN") === "en_zh");
    t("dictPairKey：en + zh-TW 归一为 en_zh", ctx.dictPairKey("en", "zh-TW") === "en_zh");
    t("dictPairKey：en + en → en_en", ctx.dictPairKey("en", "en") === "en_en");
    t("dictPairKey：en + ja 无语言对（空串）", ctx.dictPairKey("en", "ja") === "");
    t("dictPairKey：源语言非英语时没有语言对", ctx.dictPairKey("ru", "zh-CN") === "");

    t("未加载前 en_en 标记为未加载", ctx.dictPairLoaded("en_en") === false);
    const p1 = ctx.getDictPair("en_en");
    t("未加载时返回 Promise（异步语义）", !!p1 && typeof p1.then === "function");
    const lib = await p1;
    t("懒加载解析出词库并登记", !!lib && !!lib.extra && !!lib.extra.efficiency);
    t("加载后 _meta 被剔除", !Object.prototype.hasOwnProperty.call(lib.extra, "_meta"));
    t("懒加载只 fetch 一次", fetches.length === 1, JSON.stringify(fetches));
    t("加载后再取是同步返回", ctx.dictPairLoaded("en_en") === true &&
      ctx.getDictPair("en_en") === lib);
    t("dictPairCount 报告词条数", ctx.dictPairCount("en_en") === 22000, String(ctx.dictPairCount("en_en")));
    t("加载不存在的语言对返回 null", ctx.getDictPair("en_ja") === null);
    const summary = ctx.dictPairSummary();
    t("dictPairSummary 报告两对语言且 en_en 已加载",
      summary.length === 2 && summary.some(s => s.key === "en_en" && s.loaded && s.count === 22000));
  }
  {
    const { ctx, fetches } = makePairsCtx(false);
    let threw = false, got = "unset";
    try { got = await ctx.getDictPair("en_en"); } catch (_) { threw = true; }
    t("词库 404 时不抛错、返回 null（降级在线）", !threw && got === null);
    t("失败原因被记录", /HTTP 404/.test(ctx.dictPairSummary().find(s => s.key === "en_en").error));
    t("失败不会把语言对误标为已加载", ctx.dictPairLoaded("en_en") === false);
    t("失败后允许重试（再次请求会重新 fetch）",
      (await ctx.getDictPair("en_en")) === null && fetches.length === 2, String(fetches.length));
  }

  // ---------- 5. 后台行为（真实加载词库）----------
  console.log("\n【5】后台查词行为");
  function createWorker(withEnJson) {
    const sandbox = {
      console, setTimeout, clearTimeout, setInterval, clearInterval,
      Promise, Map, Set, Object, Array, String, Number, Error, JSON, Math, Date
    };
    const importCalls = [];
    const fetches = [];
    let messageHandler = null;
    let ctx = null;
    const localState = {};
    sandbox.importScripts = function () {
      const names = Array.prototype.slice.call(arguments);
      names.forEach(n => {
        importCalls.push(n);
        const p = path.join(DIR, n);
        if (!fs.existsSync(p)) throw new Error("importScripts 目标不存在: " + n);
        vm.runInContext(fs.readFileSync(p, "utf8"), ctx, { filename: n });
      });
    };
    sandbox.chrome = {
      runtime: {
        lastError: null,
        getURL: p => "chrome-extension://test/" + p,
        onMessage: { addListener(fn) { messageHandler = fn; } },
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} }
      },
      contextMenus: { removeAll(cb) { cb && cb(); }, create() {}, onClicked: { addListener() {} } },
      commands: { onCommand: { addListener() {} } },
      tabs: { query(_q, cb) { cb && cb([]); }, sendMessage(_i, _m, cb) { cb && cb(); } },
      storage: {
        sync: { get(d, cb) { cb && cb(d); }, set(_p, cb) { cb && cb(); } },
        local: {
          get(keys, cb) {
            const out = {};
            if (typeof keys === "string") { if (localState[keys] !== undefined) out[keys] = localState[keys]; }
            else if (Array.isArray(keys)) keys.forEach(k => { if (localState[k] !== undefined) out[k] = localState[k]; });
            else if (keys && typeof keys === "object") Object.keys(keys).forEach(k => {
              out[k] = localState[k] !== undefined ? localState[k] : keys[k];
            });
            cb && cb(out);
          },
          set(patch, cb) { Object.assign(localState, patch); cb && cb(); }
        }
      }
    };
    // 在线通道桩（本测试不应走到）
    sandbox.fetch = function (url) {
      fetches.push(String(url));
      if (String(url).indexOf("dict-en-en.json") >= 0) {
        if (!withEnJson) return Promise.resolve({ ok: false, status: 404, json: async () => null });
        return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(dictPath, "utf8")) });
      }
      return Promise.reject(new Error("offline test"));
    };
    sandbox.AbortController = function () { this.signal = {}; this.abort = function () {}; };
    ctx = vm.createContext(sandbox);
    sandbox.sandboxImportScripts = sandbox.importScripts;
    const src = bgSrc.replace(/^importScripts\(/m, "sandboxImportScripts(");
    vm.runInContext(src, ctx, { filename: "background.js" });
    return {
      importCalls,
      fetches,
      ask(msg) {
        return new Promise(resolve => { messageHandler(msg, {}, resp => resolve(resp)); });
      },
      evalIn(fn) { return fn(ctx); }
    };
  }

  const w = createWorker(true);
  t("启动时只加载 EN→ZH 三份词库，不 fetch EN→EN",
    w.importCalls.indexOf("dict-en-en.json") < 0 && w.fetches.length === 0,
    JSON.stringify(w.importCalls));

  const zhRes = await w.ask({ type: "HT_LOOKUP", word: "efficiency", phrases: [], target: "zh-CN" });
  t("目标中文：命中中文释义", !!zhRes && zhRes.found === true &&
    /效率|效能/.test(JSON.stringify(zhRes.result)), zhRes && zhRes.result && zhRes.result.plain);
  t("目标中文：仍命中本地词库（tier=core/extra）", !!zhRes &&
    ["core", "extra"].indexOf(zhRes.result.tier) >= 0, zhRes && zhRes.result.tier);
  t("目标中文：完全同步、无 fetch",
    w.evalIn(ctx => typeof ctx.lookupOffline("efficiency", [], "zh-CN").then !== "function") && w.fetches.length === 0);

  const jaRes = await w.ask({ type: "HT_LOOKUP", word: "efficiency", phrases: [], target: "ja" });
  t("目标日语：无语言对时返回 no-pair（由内容脚本走在线）",
    !!jaRes && jaRes.found === false && jaRes.reason === "no-pair", JSON.stringify(jaRes));
  t("无语言对时不加载 EN→EN", w.fetches.length === 0);

  const enRes = await w.ask({ type: "HT_LOOKUP", word: "efficiency", phrases: [], target: "en" });
  t("目标英文：首次查词 fetch 词库 JSON",
    w.fetches.filter(u => u.indexOf("dict-en-en.json") >= 0).length === 1, JSON.stringify(w.fetches));
  t("目标英文：命中英文释义", !!enRes && enRes.found === true &&
    /output|input|skillfulness/i.test(enRes.result.plain), enRes && enRes.result && enRes.result.plain);
  t("目标英文：角标统一为本地词库（tier=core）", !!enRes && enRes.result.tier === "core");
  t("目标英文：音标随结果返回", !!enRes && /\S/.test(enRes.result.phonetic || ""), enRes && enRes.result.phonetic);

  const enRes2 = await w.ask({ type: "HT_LOOKUP", word: "manuscript", phrases: [], target: "en" });
  t("目标英文：第二个词不再重复 fetch",
    w.fetches.filter(u => u.indexOf("dict-en-en.json") >= 0).length === 1);
  t("目标英文：第二个词正常命中", !!enRes2 && enRes2.found === true &&
    /literary work|handwritten/i.test(enRes2.result.plain));
  t("目标英文：第二个词已恢复同步返回",
    w.evalIn(ctx => typeof ctx.lookupOffline("the", [], "en").then !== "function"));

  const infRes = await w.ask({ type: "HT_LOOKUP", word: "efficiencies", phrases: [], target: "en" });
  t("EN→EN 也做词形还原（efficiencies → efficiency）",
    !!infRes && infRes.found === true && infRes.result.matched === "efficiency",
    infRes && infRes.result && infRes.result.matched);

  const compRes = await w.ask({ type: "HT_LOOKUP", word: "decision-maker", phrases: [], target: "en" });
  t("EN→EN 也做连字符拆词（decision-maker）",
    !!compRes && compRes.found === true && compRes.result.tier === "compound",
    compRes && compRes.result && compRes.result.tier);

  const info = await w.ask({ type: "HT_DICT_INFO" });
  t("HT_DICT_INFO 报告 EN→EN 词条数与语言对状态",
    !!info && info.enEn === 22000 && Array.isArray(info.pairs) &&
    info.pairs.some(p => p.key === "en_en" && p.loaded && p.count === 22000),
    JSON.stringify(info && { enEn: info.enEn, pairs: info.pairs }));

  // 词库文件 404：不崩溃、优雅降级
  const wNo = createWorker(false);
  let noThrow = true, missRes = null;
  try { missRes = await wNo.ask({ type: "HT_LOOKUP", word: "efficiency", phrases: [], target: "en" }); }
  catch (_) { noThrow = false; }
  t("EN→EN 词库缺失时不崩溃", noThrow);
  t("EN→EN 词库缺失时降级为未命中（走在线）",
    !!missRes && missRes.found === false && missRes.reason === "dict-unavailable", JSON.stringify(missRes));
  t("缺失后中文语言对仍可用",
    !!(await wNo.ask({ type: "HT_LOOKUP", word: "efficiency", phrases: [], target: "zh-CN" })).found);

  // ---------- 6. 源码契约 ----------
  console.log("\n【6】源码契约");
  t("background.js 先加载 dict-pairs.js",
    /^importScripts\("dict-pairs\.js",/m.test(bgSrc));
  t("background.js 登记默认语言对 en_zh", /registerDictPair\("en_zh"/.test(bgSrc));
  t("HT_LOOKUP 把目标语言传给 lookupOffline",
    /lookupOffline\(msg\.word, msg\.phrases, msg\.target\)/.test(bgSrc));
  t("HT_LOOKUP 同时支持同步与异步返回（return true 保活通道）",
    /typeof out\.then === "function"[\s\S]{0,220}return true;/.test(bgSrc));
  t("lookupOffline 通过语言对取词库（不再写死全局词库）",
    /const pairOrPromise = getDictPair\(pairKey\)/.test(bgSrc));
  t("content.js 请求离线查词时带上目标语言",
    /type: "HT_LOOKUP",[\s\S]{0,120}target: state\.targetLang/.test(contentSrc));

  console.log("\n  通过 " + pass + " / " + (pass + fail));
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error("测试执行异常: " + (e && e.stack || e));
  process.exit(1);
});
