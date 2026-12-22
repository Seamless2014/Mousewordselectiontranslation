/**
 * 悬译 XuanYi —— 后台 Service Worker
 *
 * 职责：
 *  1. 持有唯一的离线词库副本，处理内容脚本的查词请求（HT_LOOKUP）
 *  2. 代理在线翻译请求（内容脚本受页面 CSP 限制，跨域请求统一走后台）
 *  3. 维护右键菜单与快捷键，向当前标签页派发开关指令
 *
 * 为什么词库放在后台（v1.2.0 架构调整）：
 *  改造前词库由 content_scripts 注入，而内容脚本是「每个 frame 一份独立 JS 环境」，
 *  于是每开一个标签页、每个 iframe 都要各自解析并持有一份词库（堆约 34 MB）。
 *  实测 20 个标签页 × 平均 5 个 iframe ≈ 100 份 ≈ 3.4 GB，且同一份 6.2 MB 脚本被
 *  重复解析 100 次。改为后台集中持有后，内存恒定约 9.5 MB，与标签页数量无关。
 *  代价是每次查词多一次消息往返（实测 1–3 ms，远小于 hoverDelay 的 320 ms）。
 *
 * 性能设计（目标：本地未收录时 1 秒内出结果）：
 *  - 词库惰性初始化：service worker 被回收后重建时，首次查词才解析词库
 *  - 多通道并行竞速，首个成功结果立即返回，失败者被 abort，不再串行等待
 *  - 单通道超时 700ms，总超时 1000ms，超时后立即降级返回
 *  - 连字符合成词（decision-maker 等）先在本地拆词，不必走网络
 *  - 在线失败由内容脚本自动重试一次（超时放宽到 2.5s/3s），网络抖动不再报错
 *  - 通道健康记忆：连续失败 ≥2 次的通道冷却 120s，重试不再陪不可达通道耗时
 *  - 后台内存缓存（LRU，上限 800 条），跨标签页/iframe 复用，命中即 0 延迟
 *  - 内容脚本侧还有一层缓存，同一单词重复悬停不再发请求
 */

// ---------- 词库加载（集中持有，全局唯一副本）----------
//
// importScripts 只在 service worker 顶层可用，且要求同源相对路径。
// 顺序不能改：dict-pairs.js 先提供语言对注册表，dict-lookup.js 最后提供查询函数。
// EN→ZH 三份词库随扩展一起加载（默认语言对，命中率最高）；
// EN→EN 等语言对由 dict-pairs.js 在首次用到时懒加载，平时不占内存。
// 注意：所有文件都是顶层 var 声明，作用域是 worker 全局，重复 importScripts 无害。
importScripts("dict-pairs.js", "dict.js", "dict-extra.js", "dict-phrase.js", "dict-lookup.js");

// 默认语言对：EN→ZH（精选 + 扩展 + 词组）。
// registerDictPair 由 dict-pairs.js 提供；该文件异常缺失时跳过登记，
// 后续查词统一降级为在线，不影响 worker 启动。
if (typeof registerDictPair === "function") {
  registerDictPair("en_zh", {
    core: typeof LOCAL_DICT === "undefined" ? null : LOCAL_DICT,
    extra: typeof DICT_EXTRA === "undefined" ? null : DICT_EXTRA,
    phrase: typeof DICT_PHRASE === "undefined" ? null : DICT_PHRASE
  });
}

const HT_BG_VERSION = "1.7.0";

// dict.js / dict-extra.js / dict-phrase.js 末尾都有「仅保留合法键」的自检，
// 这里再兜一层：确认词库真的可用，否则把查词请求直接判为未命中（走在线兜底）。
const DICT_READY =
  (typeof LOCAL_DICT === "object" && !!LOCAL_DICT) ||
  (typeof DICT_EXTRA === "object" && !!DICT_EXTRA) ||
  (typeof DICT_PHRASE === "object" && !!DICT_PHRASE);

// ---------- 超时与缓存配置 ----------
const CHANNEL_TIMEOUT = 700;       // 常规单通道超时（毫秒）
const TOTAL_TIMEOUT = 1000;        // 常规整体超时（毫秒），到点即返回，不阻塞用户
const RETRY_CHANNEL_TIMEOUT = 2500; // 重试单通道超时：网络抖动时给足余量
const RETRY_TOTAL_TIMEOUT = 3000;   // 重试整体超时
const CACHE_MAX = 800;             // 后台缓存上限（条）
const CHANNEL_COOLDOWN_MS = 120000; // 通道连续失败后的冷却时长（毫秒）

// ---------- 目标语言（出海多语言）----------
// 释义可输出到 10 种语言：简体/繁体中文、英、法、西、俄、日、韩、葡、希腊。
// 白名单同时约束 popup 的传值与在线通道参数：任何非白名单值一律回落 zh-CN，
// 避免把任意字符串拼进 URL，也避免缓存被非法 key 撑大。
const TARGET_LANGS = ["zh-CN", "zh-TW", "en", "fr", "es", "ru", "ja", "ko", "pt", "el"];
const DEFAULT_TARGET = "zh-CN";

// 小写 → 规范写法。离线查词在热路径上（每次悬停都调用），用 Map 查表
// 避免每次都对白名单做 toLowerCase 循环（每次 10 个字符串分配）。
const TARGET_CANON = new Map(TARGET_LANGS.map(lang => [lang.toLowerCase(), lang]));

/**
 * 归一化目标语言：容忍大小写与下划线写法（zh_tw / ZH-TW → zh-TW），
 * 非白名单值一律回落简体中文。
 */
function normalizeTarget(raw) {
  const canon = String(raw || "").trim().replace(/_/g, "-").toLowerCase();
  return TARGET_CANON.get(canon) || DEFAULT_TARGET;
}

// ---------- 源语言（取自页面文字，不是用户设置）----------
// 内容脚本按文字系统判出 ru/ja/ko/el/ar/th/he/zh 后透传过来。
// 这里做白名单收敛：非法值一律按英语处理（历史行为），避免把任意字符串
// 拼进在线接口的 sl / langpair 参数。
const SOURCE_LANGS = ["en", "zh", "ja", "ko", "ru", "el", "ar", "th", "he", "fr", "es", "de", "pt", "it"];
const DEFAULT_SOURCE = "en";

function normalizeSource(raw) {
  const canon = String(raw || "").trim().replace(/_/g, "-").toLowerCase().split("-")[0];
  return SOURCE_LANGS.indexOf(canon) >= 0 ? canon : DEFAULT_SOURCE;
}

// chrome.tts 需要完整的 BCP-47 标签，按源语言映射到常用发音人
const TTS_LANG = {
  en: "en-US", zh: "zh-CN", ja: "ja-JP", ko: "ko-KR", ru: "ru-RU",
  el: "el-GR", ar: "ar-SA", th: "th-TH", he: "he-IL",
  fr: "fr-FR", es: "es-ES", de: "de-DE", pt: "pt-PT", it: "it-IT"
};

const cache = new Map();        // word\0target -> { ok, display, phonetic, plain, groups }

// 通道健康记忆：连续失败 ≥2 次的通道冷却一段时间，避免每次请求都陪它耗到超时。
// 典型场景：国内网络下 Google 端点不可达，若不冷却，每次重试都要白等一轮。
const channelHealth = {};       // name -> { fails: n, cooldownUntil: ts }

function noteChannelSuccess(name) {
  channelHealth[name] = { fails: 0, cooldownUntil: 0 };
}

function noteChannelFailure(name) {
  const h = channelHealth[name] || { fails: 0, cooldownUntil: 0 };
  h.fails += 1;
  if (h.fails >= 2) h.cooldownUntil = Date.now() + CHANNEL_COOLDOWN_MS;
  channelHealth[name] = h;
}

function isChannelCoolingDown(name) {
  const h = channelHealth[name];
  return !!(h && h.fails >= 2 && Date.now() < h.cooldownUntil);
}

function cacheGet(word) {
  const k = word.toLowerCase();
  if (!cache.has(k)) return null;
  const v = cache.get(k);
  // LRU：命中后移到末尾
  cache.delete(k);
  cache.set(k, v);
  return v;
}

function cacheSet(word, result) {
  const k = word.toLowerCase();
  if (cache.has(k)) cache.delete(k);
  cache.set(k, result);
  if (cache.size > CACHE_MAX) {
    // 淘汰最旧的一条
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

// ---------- 生词本（查词历史）----------
//
// 落盘到 chrome.storage.local.ht_history，与 sync 配置分离：
//   1. sync 配额仅 100 KB，留给 8 个开关字段；查词历史可能上千条，必须走 local（10 MB）
//   2. 跨标签页/多 frame 的查词请求都汇聚到后台这里统一落盘，去重一致
//
// 结构：数组 [{word, display, phonetic, plain, groups, source, ts}, ...]，最新在前。
//   - 同一 word 覆盖到最前（更新 ts/释义），不重复添加
//   - 上限 1000 条，超限淘汰最旧
//   - 任何异常必须吞掉（console.warn），不得影响查词主流程
const HISTORY_KEY = "ht_history";
const HISTORY_MAX = 1000;

/**
 * 把一次成功查词的结果落到生词本。
 * 在 HT_LOOKUP 命中、HT_TRANSLATE 成功后调用。异步进行，不阻塞响应。
 *
 * @param {string} rawWord 消息里传入的原始词（词组场景下可能只是首词）
 * @param {object} result 渲染就绪结果对象，优先取 result.matched 作为真实命中的词
 */
function recordHistory(rawWord, result) {
  try {
    if (!result) return;
    // 词组命中时 msg.word 只是首词，真正命中的是 result.matched（如 "swimming pool"）
    const w = String(result.matched || rawWord || "").trim();
    if (!w) return;
    const item = {
      word: w,
      display: result.display || w,
      phonetic: result.phonetic || "",
      plain: result.plain || "",
      groups: Array.isArray(result.groups) ? result.groups : [],
      source: result.source || "local",
      ts: Date.now()
    };
    chrome.storage.local.get(HISTORY_KEY, data => {
      if (chrome.runtime.lastError) {
        console.warn("[悬译] 生词本读取失败：" + chrome.runtime.lastError.message);
        return;
      }
      const arr = Array.isArray(data && data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
      // 去重：同一 word 覆盖到最前（旧条目删除）
      const filtered = arr.filter(it => !it || it.word !== w);
      filtered.unshift(item);
      // 截断到上限
      if (filtered.length > HISTORY_MAX) filtered.length = HISTORY_MAX;
      const toSet = {};
      toSet[HISTORY_KEY] = filtered;
      chrome.storage.local.set(toSet, () => {
        if (chrome.runtime.lastError) {
          console.warn("[悬译] 生词本写入失败：" + chrome.runtime.lastError.message);
        }
      });
    });
  } catch (e) {
    // 容错：任何异常不能影响查词主流程
    console.warn("[悬译] 生词本记录异常：" + (e && e.message ? e.message : e));
  }
}

/**
 * 给 promise 套一层超时：超时后 abort 并把该通道标记为失败。
 */
function withTimeout(run, ms, label) {
  return new Promise((resolve, reject) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      try { ctrl.abort(); } catch (_) {}
      reject(new Error(label + " 超时(" + ms + "ms)"));
    }, ms);
    run(ctrl.signal).then(
      v => { clearTimeout(timer); resolve(v); },
      e => { clearTimeout(timer); reject(e); }
    );
  });
}

// ---------- 在线翻译 ----------
// 主通道：Google 翻译免费端点（无需 Key），词典释义最全
// 备用通道：MyMemory（免费额度，无需 Key）
async function fetchGoogle(word, signal, target, source) {
  // 精简参数：dt=t 整句译文、dt=bd 词典释义；去掉 dt=rm 可减小响应体、加快解析
  const url =
    "https://translate.googleapis.com/translate_a/single" +
    "?client=gtx&sl=" + encodeURIComponent(source) +
    "&tl=" + encodeURIComponent(target) + "&dt=t&dt=bd&q=" +
    encodeURIComponent(word);

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();

  // 结构: [ [ [译文, 原文, ...], ... ], null, "en", ..., [ [词性, [释义...], ...], ... ] ]
  const translates = Array.isArray(data[0]) ? data[0] : [];
  const plain = translates.map(t => (t && t[0]) || "").join("").trim();

  // 词典释义（按词性分组）
  const groups = [];
  const dict = data[1];
  if (Array.isArray(dict)) {
    for (const d of dict) {
      if (!Array.isArray(d)) continue;
      const pos = normalizePos(d[0]);
      const defs = Array.isArray(d[1]) ? d[1].slice(0, 5).join("；") : "";
      if (defs) groups.push({ pos: pos, text: defs });
    }
  }

  if (!plain && !groups.length) throw new Error("空结果");
  return {
    ok: true,
    display: word,
    phonetic: "",
    plain: plain,
    groups: groups,
    source: "google"
  };
}

async function fetchMyMemory(word, signal, target, source) {
  const url =
    "https://api.mymemory.translated.net/get?langpair=" +
    encodeURIComponent(source) + "|" +
    encodeURIComponent(target) + "&q=" +
    encodeURIComponent(word);

  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  const text = data && data.responseData && data.responseData.translatedText;
  if (!text) throw new Error("空结果");
  // MyMemory 有时返回提示语，过滤掉
  if (/MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(text)) throw new Error("配额受限");
  return {
    ok: true,
    display: word,
    phonetic: "",
    plain: text,
    groups: [{ pos: "", text: text }],
    source: "mymemory"
  };
}

function normalizePos(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  const map = {
    noun: "n.", verb: "v.", adjective: "adj.", adverb: "adv.",
    pronoun: "pron.", preposition: "prep.", conjunction: "conj.",
    interjection: "int.", determiner: "det.", numeral: "num.",
    article: "art.", abbreviation: "abbr.", phrase: "phr."
  };
  const lower = s.toLowerCase();
  if (map[lower]) return map[lower];
  if (s.length <= 6) return s;
  return s.slice(0, 6);
}

/**
 * 并行竞速：所有通道同时发起，首个成功的结果立即返回。
 * 相比原来的「主通道失败再试备用」串行策略，最坏耗时从 8s+8s 降到 1.1s。
 *
 * @param {string} word 要翻译的词
 * @param {object} budget { channel, total } 超时预算；缺省用常规值
 * @param {string} target 目标语言（已归一化的白名单值）
 * @param {string} source 源语言（已归一化的白名单值）
 */
function raceChannels(word, budget, target, source) {
  const channelTimeout = (budget && budget.channel) || CHANNEL_TIMEOUT;
  const totalTimeout = (budget && budget.total) || TOTAL_TIMEOUT;
  const channels = [
    { name: "Google", run: sig => fetchGoogle(word, sig, target, source) },
    { name: "MyMemory", run: sig => fetchMyMemory(word, sig, target, source) }
  ];

  // 健康通道优先；全部处于冷却时则照常尝试（有结果总比没有强）
  let active = channels.filter(ch => !isChannelCoolingDown(ch.name));
  if (!active.length) active = channels;

  return new Promise(resolve => {
    let settled = false;
    let failed = 0;
    const errors = [];

    const finish = res => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      resolve(res);
    };

    // 整体兜底：无论通道状态如何，到点就返回，绝不拖住用户
    const hardTimer = setTimeout(() => {
      const detail = errors.length ? "（" + errors.join(" / ") + "）" : "";
      finish({
        ok: false,
        error: "翻译服务响应超时，已超过 " + totalTimeout + "ms" + detail
      });
    }, totalTimeout);

    active.forEach(ch => {
      withTimeout(ch.run, channelTimeout, ch.name)
        .then(res => {
          if (res && res.ok) {
            noteChannelSuccess(ch.name);
            finish(res);
          }
        })
        .catch(e => {
          noteChannelFailure(ch.name);
          // 错误信息带通道名前缀，便于排查是哪条通道失败
          errors.push(ch.name + ": " + (e && e.message ? e.message : String(e)));
          failed++;
          // 参与本轮的通道都失败：立即返回错误，不必等总超时
          if (failed === active.length) {
            finish({ ok: false, error: "翻译服务暂时不可用（" + errors.join(" / ") + "）" });
          }
        });
    });
  });
}

/**
 * 在线翻译。opts.extended 为 true 时使用放宽的超时预算——
 * 这是内容脚本失败重试时传的标记：第一次用短超时快速失败，
 * 重试用长超时兜住网络抖动，避免动辄报「暂时不可用」。
 *
 * opts.target 是目标语言：缓存键必须带上它，否则英文词先按中文译、
 * 再切到日语时会读到中文缓存。
 */
async function translate(word, opts) {
  const target = normalizeTarget(opts && opts.target);
  const source = normalizeSource(opts && opts.source);
  // 源语言也进键：同一个词形在不同文字系统里可能是不同语言
  const key = word + "\u0000" + source + "\u0000" + target;
  const hit = cacheGet(key);
  if (hit) return hit;

  const budget = (opts && opts.extended)
    ? { channel: RETRY_CHANNEL_TIMEOUT, total: RETRY_TOTAL_TIMEOUT }
    : null;
  const res = await raceChannels(word, budget, target, source);
  // 仅缓存成功结果，避免把临时失败固化
  if (res && res.ok) cacheSet(key, res);
  return res;
}

// ---------- 离线词库查询（v1.2.0）----------
//
// 内容脚本不再持有词库，改为发 HT_LOOKUP 消息到这里查。
// 返回的是「渲染就绪」结构（与在线结果同形），内容脚本拿到即可直接画气泡。
//
// 惰性初始化说明：
//   service worker 空闲约 30s 会被浏览器回收，但 importScripts 在重建时会
//   重新执行，所以 DICT_READY 总是正确的。这里额外做的是——把"首次查词"作为
//   唯一的重建触发点，不需要 chrome.alarms 常驻唤醒（那会白白耗电）。
// 字段拆解（v1.3.0）：
//   msg.word    —— 悬停位置所在的单个单词
//   msg.phrases —— 以该单词为中心扩展出的词组候选数组（由短到长，可能为空）
//
// 查询顺序（分层优先，2026-10-10 决策）：
//   1. 先查单词。
//   2. 单词命中且 tier=core（精选词库，手工校订）→ 直接返回单词。
//      理由：精选单词释义质量高于词组（"the" 就是"定冠词"，不必给整条搭配），
//      且点某个字就查那个字，最符合直觉。
//   3. 单词未命中，或命中的是 extra（ECDICT 机器生成词条）→ 按候选由短到长
//      试词组，命中即用。
//      理由：扩展词条释义质量明显偏低（pool = "池；水塘"），
//      而词组是固定搭配、释义更准（swimming pool = "游泳池"）。
//
// 例：
//   悬停 "swimming pool" 的 pool → pool 仅 extra，让位词组 → "游泳池"
//   悬停 "out of the blue" 的 the → the 是 core，返回 "定冠词"
//   悬停 "insofar as" 的 insofar → 单词未收录 → "在...的限度内"
// 目标语言 → 语言对键的缓存：离线查词在热路径上（每次悬停都会走），
// 避免每次都做 normalizeTarget 的白名单遍历与 dictPairKey 的字符串切分。
const PAIR_KEY_CACHE = new Map();

function pairKeyForTarget(rawTarget) {
  const target = normalizeTarget(rawTarget);
  let key = PAIR_KEY_CACHE.get(target);
  if (key === undefined) {
    key = typeof dictPairKey === "function" ? dictPairKey("en", target) : "";
    PAIR_KEY_CACHE.set(target, key);
  }
  return key;
}

/**
 * 在已加载的语言对内查词（同步部分）。
 * EN→ZH 同步返回；EN→EN 由调用方在 payload 就绪后进入这里。
 */
function lookupInPairData(pair, pairKey, w, list) {
  if (!pair || (!pair.core && !pair.extra && !pair.phrase)) {
    return { ok: false, found: false, reason: "dict-unavailable" };
  }

  const wordHit = w ? lookupInPair(pair.core, pair.extra, pair.phrase, w) : null;
  // 精选单词直接胜出，不查词组
  if (wordHit && wordHit.tier === "core") {
    return { ok: true, found: true, result: pairResult(wordHit, pairKey) };
  }

  // 词组按候选顺序（由短到长）试，命中即用
  if (list.length) {
    for (const p of list) {
      const s = String(p || "");
      if (s.indexOf(" ") < 0) continue; // 单段不算词组
      const phraseHit = lookupInPair(pair.core, pair.extra, pair.phrase, s);
      if (phraseHit) return { ok: true, found: true, result: pairResult(phraseHit, pairKey) };
    }
  }

  // 词组都没命中 → 回落到那个 extra 单词（有总比没有好）
  if (wordHit) return { ok: true, found: true, result: pairResult(wordHit, pairKey) };
  return { ok: true, found: false };
}

/**
 * 把查询命中组装成气泡结果。
 * EN→EN 只有一份词库，词条角标统一显示「本地词库」；
 * 合成词（compound）与词组（phrase）保持原样。
 */
function pairResult(hit, pairKey) {
  const r = buildLocalResult(hit);
  if (pairKey === "en_en" && r.tier === "extra") r.tier = "core";
  return r;
}

/**
 * 离线查词入口。
 *
 * 返回对象或 Promise：语言对已就绪（EN→ZH、或 EN→EN 已加载过）时同步返回，
 * 只有 EN→EN 首次查词需要 await 懒加载。调用方用 typeof .then 判断。
 */
function lookupOffline(rawWord, rawPhrases, rawTarget) {
  const w = String(rawWord || "").toLowerCase().trim();
  const list = Array.isArray(rawPhrases) ? rawPhrases : [];
  if (!w && !list.length) return { ok: false, found: false, reason: "empty" };
  // 语言对注册表异常缺失（文件损坏/加载失败）时按词库不可用处理
  if (typeof dictPairKey !== "function" || typeof getDictPair !== "function") {
    return { ok: false, found: false, reason: "dict-unavailable" };
  }

  // 语言对分片：本地词库都是「英 → 外」方向，源语言固定英语，目标由设置决定。
  // 没有对应语言对（如 EN→JA）时直接返回 no-pair，由内容脚本走在线通道。
  const pairKey = pairKeyForTarget(rawTarget);
  if (!pairKey) return { ok: false, found: false, reason: "no-pair" };

  const pairOrPromise = getDictPair(pairKey);
  if (!pairOrPromise) return { ok: false, found: false, reason: "dict-unavailable" };

  if (typeof pairOrPromise.then === "function") {
    return pairOrPromise.then(pair => pair
      ? lookupInPairData(pair, pairKey, w, list)
      : { ok: false, found: false, reason: "dict-unavailable" });
  }
  return lookupInPairData(pairOrPromise, pairKey, w, list);
}

// ---------- 消息路由 ----------
// 说明：取词开关（enabled / onlineFallback / showPhonetic / showBall）一律由
// 各上下文直接读写 chrome.storage.sync，不经后台中转 —— 这样 service worker
// 休眠时开关依然可靠，也不会出现多上下文写入竞态。
// 后台只负责两件事：离线查词、在线翻译代理。
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "HT_LOOKUP") {
    // EN→ZH 是纯内存同步操作；EN→EN 首次查词需要先 fetch 词库 JSON，
    // 因此这里两种返回形态都要处理：同步结果直接响应，Promise 则异步响应。
    const finish = resp => {
      // 命中本地词库 → 异步落到生词本（不阻塞响应）
      if (resp && resp.ok && resp.found && resp.result) {
        recordHistory(msg.word, resp.result);
      }
      sendResponse(resp);
    };
    let out;
    try {
      out = lookupOffline(msg.word, msg.phrases, msg.target);
    } catch (e) {
      sendResponse({ ok: false, found: false, reason: String(e && e.message ? e.message : e) });
      return false;
    }
    if (out && typeof out.then === "function") {
      out.then(finish, e => sendResponse({
        ok: false, found: false, reason: String(e && e.message ? e.message : e)
      }));
      return true; // 异步响应
    }
    finish(out);
    return false; // 已同步响应
  }

  if (msg.type === "HT_GET_WORDS") {
    // popup 拉取生词本列表
    chrome.storage.local.get(HISTORY_KEY, data => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      const arr = Array.isArray(data && data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
      sendResponse({ ok: true, words: arr });
    });
    return true; // 异步响应
  }

  if (msg.type === "HT_DEL_WORD") {
    // 从生词本删除指定词
    const w = String(msg.word || "").trim();
    if (!w) { sendResponse({ ok: false, error: "empty word" }); return false; }
    chrome.storage.local.get(HISTORY_KEY, data => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      const arr = Array.isArray(data && data[HISTORY_KEY]) ? data[HISTORY_KEY] : [];
      const filtered = arr.filter(it => !it || it.word !== w);
      const toSet = {};
      toSet[HISTORY_KEY] = filtered;
      chrome.storage.local.set(toSet, () => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        sendResponse({ ok: true });
      });
    });
    return true; // 异步响应
  }

  if (msg.type === "HT_CLEAR_WORDS") {
    // 清空生词本
    const toSet = {};
    toSet[HISTORY_KEY] = [];
    chrome.storage.local.set(toSet, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      sendResponse({ ok: true });
    });
    return true; // 异步响应
  }

  if (msg.type === "HT_DICT_INFO") {
    // popup 用于展示词条数（popup 不再自己加载 2.1 MB 词库）
    const core = typeof LOCAL_DICT === "object" && LOCAL_DICT ? Object.keys(LOCAL_DICT).length : 0;
    const extra = typeof DICT_EXTRA === "object" && DICT_EXTRA ? Object.keys(DICT_EXTRA).length : 0;
    const phrase = typeof DICT_PHRASE === "object" && DICT_PHRASE ? Object.keys(DICT_PHRASE).length : 0;
    const enEn = typeof dictPairCount === "function" ? dictPairCount("en_en") : 0;
    sendResponse({
      ok: DICT_READY, core: core, extra: extra, phrase: phrase, enEn: enEn,
      // 已加载/支持的语言对，供 popup 与诊断使用
      pairs: typeof dictPairSummary === "function" ? dictPairSummary() : [],
      words: core + extra, total: core + extra + phrase, version: HT_BG_VERSION
    });
    return false;
  }

  if (msg.type === "HT_TRANSLATE") {
    const w = String(msg.word || "").trim();
    const selection = msg.selection ? String(msg.selection).trim() : w;
    const isWithContext = !!(msg.context && msg.context !== w) || (selection !== w && selection.length > 0);
    // 目标语言/源语言统一在这里归一化，下面所有在线请求都用同一组值
    const target = normalizeTarget(msg.target);
    const source = normalizeSource(msg.source);

    // 带上下文翻译：同时翻译"完整句/段落"和"用户选中片段"
    // 两者并行请求，各自竞速通道，取最快结果
    if (isWithContext) {
      Promise.all([
        // 完整文本翻译（带上下文）
        translate(w, { extended: msg.extended === true, target: target, source: source }),
        // 选段原文翻译（独立请求，保证精确对应）
        selection !== w ? translate(selection, { extended: msg.extended === true, target: target, source: source }) : Promise.resolve(null)
      ]).then(([fullRes, selRes]) => {
        const combinedOk = (fullRes && fullRes.ok) || (selRes && selRes.ok);
        if (!combinedOk) {
          sendResponse({ ok: false, error: (fullRes && fullRes.error) || (selRes && selRes.error) || "翻译失败" });
          return;
        }
        const response = { ok: true, source: "google" };
        if (fullRes && fullRes.ok) response.fullTranslated = fullRes.plain;
        if (selRes && selRes.ok) {
          response.selectionTranslated = selRes.plain;
          response.plain = selRes.plain;
        } else if (fullRes && fullRes.ok) {
          // 选段翻译失败则用完整译文（可能不完全对应，但总比没有好）
          response.selectionTranslated = fullRes.plain;
          response.plain = fullRes.plain;
        }
        // 异步记录（优先选段译文）
        recordHistory(selection, {
          plain: response.selectionTranslated,
          source: "online"
        });
        sendResponse(response);
      }).catch(e => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
      return true; // 异步响应
    }

    // 普通翻译（无上下文）：走原有流程
    translate(w, { extended: msg.extended === true, target: target, source: source })
      .then(res => {
        if (res && res.ok) recordHistory(w, res);
        sendResponse(res);
      })
      .catch(e => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
    return true; // 异步响应
  }

  if (msg.type === "HT_TTS") {
    // 单词发音：chrome.tts 只能在 service worker / popup 中调用，content 脚本无权访问。
    // 朗读是异步动作，但先同步返回 ok 让内容脚本不阻塞；失败由 onEvent 记日志。
    // 容错：浏览器禁用 TTS 或权限缺失时返回结构化错误（success=false + message），
    // 内容脚本本身不依赖响应做后续动作，但保持协议一致性。
    const w = String(msg.word || "").trim();
    if (!w) { sendResponse({ ok: false, error: "empty word" }); return false; }
    if (typeof chrome === "undefined" || !chrome.tts || typeof chrome.tts.speak !== "function") {
      sendResponse({ ok: false, error: "chrome.tts 不可用（缺少权限或浏览器不支持）" });
      return false;
    }
    try {
      chrome.tts.speak(w, {
        // 日语/俄语等按源语言选发音人，否则会用英文音色硬读假名/西里尔
        lang: TTS_LANG[normalizeSource(msg.source)] || "en-US",
        rate: 0.95,
        pitch: 1.0,
        volume: 1.0,
        onEvent: function (e) {
          if (e && e.type === "error") {
            console.warn("[悬译] TTS 朗读失败：" + (e.errorMessage || "未知错误"));
          }
        }
      });
      sendResponse({ ok: true });
    } catch (e) {
      sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
    }
    return false;
  }
});

// ---------- 右键菜单 ----------
const MENU_ID = "ht-toggle-menu";

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "开启/关闭悬译",
      contexts: ["page", "selection", "link"]
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  createMenus();
  chrome.storage.sync.get(
    { enabled: true, onlineFallback: true, showPhonetic: true, showTts: true, enableSelection: true, hoverDelay: 320, showBall: true, disabledSites: [] },
    cfg => {
      // 仅在首次安装（无既有值）时写入默认值
      chrome.storage.sync.set(cfg);
    }
  );
});

chrome.runtime.onStartup.addListener(createMenus);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab || tab.id == null) return;
  toggleForTab(tab.id);
});

// ---------- 快捷键 ----------
chrome.commands.onCommand.addListener(command => {
  if (command !== "toggle-hover-translate") return;
  chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
    const tab = tabs && tabs[0];
    if (!tab || tab.id == null) return;
    toggleForTab(tab.id);
  });
});

/**
 * 切换指定标签页的取词开关。
 *
 * 以 storage 中的 enabled 值为唯一事实来源：先翻转 storage，再由内容脚本的
 * storage.onChanged 回调同步 UI，避免「内容脚本回应 -> 后台写 storage」的竞态。
 * 同时仍向内容脚本发一条 HT_TOGGLE，让不支持 storage 同步的极端场景（如
 * 权限受限的框架）也能立即响应。
 */
function toggleForTab(tabId) {
  chrome.storage.sync.get({ enabled: true }, cfg => {
    void chrome.runtime.lastError;
    const next = !(cfg.enabled !== false);
    chrome.storage.sync.set({ enabled: next }, () => {
      void chrome.runtime.lastError;
    });
    // 通知内容脚本立即切换（若页面尚未注入脚本则会报错，静默忽略）
    chrome.tabs.sendMessage(tabId, { type: "HT_SET", enabled: next }, () => {
      void chrome.runtime.lastError;
    });
  });
}
