/**
 * 离线词库语言对注册表（v1.7.0）。
 *
 * 为什么分片：一个语言对动辄数 MB（EN→ZH 约 7.6 MB 的 js、EN→EN 约 2.8 MB），
 * 全量常驻 service worker 会拖慢冷启动、白占内存。这里声明「有哪些语言对、
 * 各自数据在哪」，只在用户真的以该语言为目标查词时才把数据读进来。
 *
 * 为什么 EN→EN 用 JSON + fetch，而不是 importScripts：
 *   MV3 的 service worker 只允许在「首次脚本求值」期间调用 importScripts，
 *   消息处理/定时器里再调用会被 Chrome 直接拒绝（实测：
 *   "The script at 'chrome-extension://…/dict-en-en.json' failed to load."）。
 *   fetch + JSON.parse 不受这个限制，且同样不需要 eval，符合默认 CSP。
 *
 * 词库对象统一交给 dict-lookup.js 的 lookupInPair(core, extra, phrase, word)：
 *   core   —— 精选核心词（命中率最高、释义更精炼），可为 null
 *   extra  —— 扩展词（ECDICT 等大词库）
 *   phrase —— 词组词库（可选）
 * EN→EN 没有精选层，core 为 null，全部字词走 extra。
 *
 * 新增语言对的做法：
 *   1. 用构建脚本（build-dict-en-en.py 为模板）生成 dict-<src>-<dst>.json；
 *   2. 在 DICT_PAIRS 里登记键与 url（随扩展一起打包的那种可登记 files）。
 */
var DICT_PAIRS = {
  // 随扩展一起 importScripts 的默认语言对（后台启动时立即可用，同步查询）
  en_zh: { files: ["dict.js", "dict-extra.js", "dict-phrase.js"], loaded: false },
  // 懒加载语言对：首次用到时 fetch + JSON.parse
  en_en: { url: "dict-en-en.json", loaded: false }
};

// 已加载的词库对象：pair -> { core, extra, phrase }
var DICT_PAIR_LIB = {};

/** 把 source/target 归一成注册键（zh-CN / zh-TW / zh 统一落到 zh） */
function dictPairKey(source, target) {
  var s = String(source || "en").toLowerCase().split(/[-_]/)[0];
  var t = String(target || "").toLowerCase().split(/[-_]/)[0];
  if (!s || !t) return "";
  var key = s + "_" + t;
  return Object.prototype.hasOwnProperty.call(DICT_PAIRS, key) ? key : "";
}

/** 登记已加载的语言对（后台加载完词库文件/JSON 后调用） */
function registerDictPair(key, lib) {
  if (!Object.prototype.hasOwnProperty.call(DICT_PAIRS, key) || !lib) return false;
  // 三份词库全空说明加载失败（例如文件缺失），不要登记成「已加载」
  if (!lib.core && !lib.extra && !lib.phrase) return false;
  DICT_PAIR_LIB[key] = lib;
  DICT_PAIRS[key].loaded = true;
  DICT_PAIRS[key].error = "";
  return true;
}

function dictPairLoaded(key) {
  return !!(key && DICT_PAIRS[key] && DICT_PAIRS[key].loaded && DICT_PAIR_LIB[key]);
}

/**
 * 取语言对词库。
 *
 * 返回值有三种：
 *   - 词库对象 { core, extra, phrase }：已加载，调用方可同步查询（EN→ZH 永远走这条）
 *   - Promise<词库对象|null>：正在/需要懒加载，调用方要 await（EN→EN 首次查词）
 *   - null：没有该语言对或加载失败
 *
 * 失败不抛错：词库文件损坏/缺失时降级到在线通道，不应让取词链路报错。
 */
function getDictPair(key) {
  if (!key) return null;
  if (dictPairLoaded(key)) return DICT_PAIR_LIB[key];

  var p = DICT_PAIRS[key];
  if (!p || !p.url) return null;
  if (p.promise) return p.promise;

  p.promise = fetch(chrome.runtime.getURL(p.url))
    .then(function (res) {
      if (!res || !res.ok) throw new Error("HTTP " + (res && res.status));
      return res.json();
    })
    .then(function (data) {
      if (!data || typeof data !== "object") throw new Error("empty dict");
      // _meta 只用于溯源（来源/许可/条数），不参与查词
      if (data._meta) delete data._meta;
      registerDictPair(key, { core: null, extra: data, phrase: null });
      return DICT_PAIR_LIB[key] || null;
    })
    .catch(function (e) {
      p.error = String((e && e.message) || e);
      p.promise = null;   // 允许下次重试（瞬时 IO 失败不该永久锁死）
      return null;
    });
  return p.promise;
}

/**
 * 兼容入口：确保语言对可用。
 * @returns {boolean|Promise<boolean>} 已加载返回 true，懒加载中返回 Promise<boolean>
 */
function ensureDictPair(key) {
  var r = getDictPair(key);
  if (r && typeof r.then === "function") {
    return r.then(function (lib) { return !!lib; });
  }
  return !!r;
}

/** 语言对词条数（精选 + 扩展，供 popup/诊断展示） */
function dictPairCount(key) {
  var lib = DICT_PAIR_LIB[key];
  if (!lib) return 0;
  var n = 0;
  if (lib.core) n += Object.keys(lib.core).length;
  if (lib.extra) n += Object.keys(lib.extra).length;
  return n;
}

/** 供 popup / 调试展示：支持的语言对、加载状态与失败原因 */
function dictPairSummary() {
  return Object.keys(DICT_PAIRS).map(function (k) {
    return { key: k, loaded: !!DICT_PAIRS[k].loaded, count: dictPairCount(k), error: DICT_PAIRS[k].error || "" };
  });
}
