/**
 * iframe 悬浮球与气泡边界修复的单元测试（无第三方依赖）。
 *
 * 被测对象是 content.js 中**真实发布函数**的源码（按函数名提取后用假 DOM 驱动），
 * 不是复制一份实现来测，避免"测试通过但线上不对"。
 *
 * 覆盖两组修复：
 *   A. iframe 修复：子框架不渲染悬浮球
 *      - isSubFrame()：top / 子框架 / 跨域抛错
 *      - isFrameUsable()：顶层不受限、可见子框架可用、0×0 不可用、
 *        过小（<200×120）不可用、跨域子框架同样受限
 *      - 结构约束：ensureBall 有统一守门、loadSettings 条件、start() 赋值顺序
 *   B. 气泡边界：P0 测量时机 + 四向夹紧、P1 窄框架宽度自适应
 *
 * 运行：node test-iframe-fix.js
 */
"use strict";
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
let pass = 0, fail = 0;
const t = (n, c, x) => {
  if (c) { pass++; console.log("  ✓ " + n); }
  else { fail++; console.log("  ✗ " + n + (x !== undefined ? " → " + x : "")); }
};

console.log("=".repeat(58));
console.log("iframe 悬浮球与气泡边界修复 · 单元测试");
console.log("=".repeat(58));

const src = fs.readFileSync(path.join(DIR, "content.js"), "utf8");

/* ---------------- 源码提取工具 ---------------- */

/** 按函数名提取函数源码（花括号计数，支持嵌套块） */
function extractFunction(source, name) {
  const start = source.indexOf("function " + name + "(");
  if (start < 0) throw new Error("未找到函数定义: " + name);
  let i = source.indexOf("{", start);
  let depth = 0;
  for (let j = i; j < source.length; j++) {
    const c = source[j];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return source.slice(start, j + 1);
    }
  }
  throw new Error("函数括号不匹配: " + name);
}

const MIN_W = Number((/MIN_FRAME_W\s*=\s*(\d+)/.exec(src) || [])[1]);
const MIN_H = Number((/MIN_FRAME_H\s*=\s*(\d+)/.exec(src) || [])[1]);

const isFrameUsableSrc = extractFunction(src, "isFrameUsable");
const isSubFrameSrc = extractFunction(src, "isSubFrame");
const positionBubbleSrc = extractFunction(src, "positionBubble");

/* ---------------- 假 window 驱动 ---------------- */

/**
 * 构造一个可配置的 window，交给从源码提取出的函数执行。
 * crossOrigin=true 时访问 window.top 会抛错，模拟跨域 iframe 的真实行为。
 */
function makeWindow(cfg) {
  const self = { name: "self" };
  const win = {};
  Object.defineProperty(win, "innerWidth", { value: cfg.w, configurable: true });
  Object.defineProperty(win, "innerHeight", { value: cfg.h, configurable: true });
  win.self = self;
  win.top = cfg.isTop ? self : { name: "top" };
  if (cfg.crossOrigin) {
    Object.defineProperty(win, "top", {
      get() { throw new Error("SecurityError: cross-origin frame"); },
      configurable: true,
    });
  }
  return win;
}

function runFrameFn(fnSrc, cfg) {
  const win = makeWindow(cfg);
  const name = fnSrc.slice(9, fnSrc.indexOf("("));
  const fn = new Function("window", "MIN_FRAME_W", "MIN_FRAME_H",
    fnSrc + "\nreturn " + name + "();");
  return fn(win, MIN_W, MIN_H);
}

/* ---------------- A1. isSubFrame ---------------- */

console.log("\n[A1] isSubFrame() —— 是否为子框架");
t("顶层窗口判定为 false", runFrameFn(isSubFrameSrc, { isTop: true, w: 1280, h: 720 }) === false);
t("子框架判定为 true", runFrameFn(isSubFrameSrc, { isTop: false, w: 400, h: 300 }) === true);
t("跨域子框架（访问 top 抛错）判定为 true", runFrameFn(isSubFrameSrc, { isTop: false, w: 400, h: 300, crossOrigin: true }) === true);

/* ---------------- A2. isFrameUsable ---------------- */

console.log("\n[A2] isFrameUsable() —— 框架是否启用取词（阈值 " + MIN_W + "×" + MIN_H + "）");
const U = cfg => runFrameFn(isFrameUsableSrc, cfg);

t("顶层 1280×720 → 启用", U({ isTop: true, w: 1280, h: 720 }) === true);
t("顶层窄窗口 120×80 → 仍启用（阈值只约束子框架）", U({ isTop: true, w: 120, h: 80 }) === true);
t("可见子框架 400×300 → 启用", U({ isTop: false, w: 400, h: 300 }) === true);
t("可见子框架 240×200 → 启用（窄但放得下）", U({ isTop: false, w: 240, h: 200 }) === true);
t("可见子框架 0×0（display:none）→ 不启用", U({ isTop: false, w: 0, h: 0 }) === false);
t("可见子框架 150×100（过小）→ 不启用", U({ isTop: false, w: 150, h: 100 }) === false);
t("子框架 300×50（细条容器）→ 不启用", U({ isTop: false, w: 300, h: 50 }) === false);
t("子框架 199×120（宽差 1 像素）→ 不启用", U({ isTop: false, w: MIN_W - 1, h: MIN_H }) === false);
t("子框架 200×119（高差 1 像素）→ 不启用", U({ isTop: false, w: MIN_W, h: MIN_H - 1 }) === false);
t("子框架 200×120（恰好等于阈值）→ 启用", U({ isTop: false, w: MIN_W, h: MIN_H }) === true);
t("跨域子框架 400×300 → 启用", U({ isTop: false, w: 400, h: 300, crossOrigin: true }) === true);
t("跨域子框架 0×0 → 不启用", U({ isTop: false, w: 0, h: 0, crossOrigin: true }) === false);

/* ---------------- A3. 结构约束 ---------------- */

console.log("\n[A3] 结构约束 —— 球创建路径是否被统一拦截");
const ensureBallSrc = extractFunction(src, "ensureBall");
const loadSettingsIdx = src.indexOf("function loadSettings");
const loadSettingsBody = src.slice(loadSettingsIdx, loadSettingsIdx + 2600);

t("ensureBall 开头有子框架/隐藏框架守门",
  /function ensureBall\(\)\s*\{[\s\S]{0,300}state\.isSubFrame\s*\|\|\s*state\.frameHidden/.test(ensureBallSrc));
t("守门位于球元素创建之前",
  ensureBallSrc.indexOf("state.isSubFrame") < ensureBallSrc.indexOf("createElement(\"div\")"));
t("loadSettings 建球条件同时校验 frameHidden 与 isSubFrame",
  /showBall\s*&&\s*!state\.siteDisabled\s*&&\s*!state\.frameHidden\s*&&\s*!state\.isSubFrame/.test(loadSettingsBody));
t("start() 先计算 isSubFrame 再读取设置",
  /state\.isSubFrame\s*=\s*isSubFrame\(\)[\s\S]{0,120}loadSettings\(\)/.test(src));
t("state 声明了 isSubFrame 字段", /isSubFrame\s*:\s*false/.test(src));
t("ensureBall 是唯一的球创建入口（仅一处 createElement + ht-ball 赋值）",
  (src.match(/className\s*=\s*"ht-ball"/g) || []).length === 1);

/* ---------------- A4. ensureBall 行为 ---------------- */

console.log("\n[A4] ensureBall() —— 子框架不建球（行为级）");

function runEnsureBall(cfg) {
  const state = {
    ball: null, hideTimer: null, siteDisabled: false, enabled: true,
    ballPos: null, ballSuppressClick: false,
    frameHidden: !!cfg.frameHidden, isSubFrame: !!cfg.isSubFrame,
  };
  let created = 0, appended = 0, posLoaded = 0;
  const document = {
    body: { contains: () => false, appendChild: () => { appended++; } },
    createElement: () => {
      created++;
      return { className: "", setAttribute() {}, addEventListener() {}, style: {} };
    },
  };
  // ensureBall 依赖的外部函数，全部用空实现替代（只观察是否被调用）
  // tt 为页面文案国际化助手，这里直接返回中文兜底值
  const exec = new Function("state", "document", "bindBallDrag", "updateBall",
    "setEnabled", "applyBallPos", "loadBallPos", "tt",
    ensureBallSrc + "\nreturn ensureBall();");
  const ret = exec(state, document, () => {}, () => {}, () => {}, () => {}, () => { posLoaded++; },
    (k, fb) => fb);
  return { ret, created, appended, posLoaded, state };
}

const b1 = runEnsureBall({ isSubFrame: true });
t("子框架：返回 null（不创建球）", b1.ret === null, "ret=" + (b1.ret && b1.ret.className));
t("子框架：未调用 createElement（守门先于创建）", b1.created === 0, "created=" + b1.created);
t("子框架：未挂载任何节点", b1.appended === 0, "appended=" + b1.appended);

const b2 = runEnsureBall({ frameHidden: true });
t("隐藏框架：返回 null（不创建球）", b2.ret === null);
t("隐藏框架：未调用 createElement", b2.created === 0);

const b3 = runEnsureBall({});
t("顶层：正常创建并返回球元素", !!b3.ret && b3.ret.className === "ht-ball");
t("顶层：只创建 1 个元素并挂载", b3.created === 1 && b3.appended === 1, "created=" + b3.created + " appended=" + b3.appended);

/* ---------------- A5. 动态显示后重新启用 ---------------- */

console.log("\n[A5] refreshFrameUsable() —— 隐藏/过小 iframe 变为可用后重新启用");

const refreshSrc = extractFunction(src, "refreshFrameUsable");

function runRefresh(cfg) {
  const state = { frameHidden: !!cfg.frameHidden };
  let probe = 0;
  const logs = [];
  const exec = new Function("state", "isFrameUsable", "probeDictInfo", "console", "HT_VERSION",
    refreshSrc + "\nreturn refreshFrameUsable();");
  exec(state, () => cfg.usable, () => { probe++; },
    { info: (m) => logs.push(m) }, "1.5.0");
  return { state, probe, logs };
}

const r1 = runRefresh({ frameHidden: true, usable: false });
t("仍不可用：保持禁用状态", r1.state.frameHidden === true);
t("仍不可用：不请求词库信息", r1.probe === 0);

const r2 = runRefresh({ frameHidden: true, usable: true });
t("已变为可用：解除禁用", r2.state.frameHidden === false, "frameHidden=" + r2.state.frameHidden);
t("已变为可用：补一次 probeDictInfo", r2.probe === 1, "probe=" + r2.probe);
t("已变为可用：输出启用日志", r2.logs.length === 1);

const r3 = runRefresh({ frameHidden: false, usable: true });
t("原本已启用：早退，不重复 probe", r3.probe === 0);

const startSrc = extractFunction(src, "start");
t("start() 不再因 frameHidden 直接 return（否则永久失去取词能力）",
  !/if\s*\(\s*state\.frameHidden\s*\)\s*return\s*;/.test(startSrc));
t("start() 无条件绑定监听器，仅 probeDictInfo 受 frameHidden 约束",
  /listenStorage\(\)[\s\S]{0,200}listenMessages\(\)[\s\S]{0,200}if\s*\(\s*!state\.frameHidden\)\s*probeDictInfo\(\)/.test(startSrc));

const mmIdx = src.indexOf("function onMouseMove(");
const mmGuard = src.indexOf("state.frameHidden || state.siteDisabled", mmIdx);
const mmRefresh = src.indexOf("refreshFrameUsable();", mmIdx);
t("onMouseMove 在取词守门之前复核框架可用性",
  mmRefresh > mmIdx && mmRefresh < mmGuard, "refresh@" + mmRefresh + " guard@" + mmGuard);

const muIdx = src.indexOf("function onMouseUp(");
const muGuard = src.indexOf("state.frameHidden", muIdx);
const muRefresh = src.indexOf("refreshFrameUsable();", muIdx);
t("onMouseUp 同样在守门之前复核（划词路径不被漏掉）",
  muRefresh > muIdx && muRefresh < muGuard, "refresh@" + muRefresh + " guard@" + muGuard);

/* ---------------- A6. 动态恢复的幂等性与真实判定链路 ---------------- */

console.log("\n[A6] 动态恢复 —— 幂等、状态顺序、真实阈值链路");

/** 多次调用同一个 refreshFrameUsable，观察 probe 与日志是否只发生一次 */
const seqState = { frameHidden: true };
let seqUsable = false, seqProbe = 0, seqProbeSawHidden = null;
const seqLogs = [];
const seqRefresh = new Function("state", "isFrameUsable", "probeDictInfo", "console", "HT_VERSION",
  refreshSrc + "\nreturn refreshFrameUsable;")(
  seqState,
  () => seqUsable,
  () => { seqProbe++; seqProbeSawHidden = seqState.frameHidden; },
  { info: m => seqLogs.push(m) },
  "1.5.0"
);

seqRefresh();
seqRefresh();
t("仍不可用时连续交互两次：0 次 probe", seqProbe === 0, "probe=" + seqProbe);
t("仍不可用时：保持禁用", seqState.frameHidden === true);

seqUsable = true;
seqRefresh();
t("恢复时 probe 恰好 1 次", seqProbe === 1, "probe=" + seqProbe);
t("probe 时 frameHidden 已解除（先改状态再拉词库）", seqProbeSawHidden === false,
  "probe 时 frameHidden=" + seqProbeSawHidden);
t("恢复时只打印 1 条启用日志", seqLogs.length === 1);
t("启用日志带版本号 1.5.0", /1\.5\.0/.test(seqLogs[0] || ""), seqLogs[0] || "无日志");

seqRefresh();
seqRefresh();
t("恢复后重复触发：不再 probe（幂等）", seqProbe === 1, "probe=" + seqProbe);
t("恢复后重复触发：日志不重复", seqLogs.length === 1, "logs=" + seqLogs.length);

// 恢复之后又被缩小：不该反向禁用（已知限制 4 的显式契约）
seqUsable = false;
seqRefresh();
t("恢复后又缩小：保持启用，不反向禁用", seqState.frameHidden === false);

/**
 * 端到端：把真实的 isFrameUsable 交给真实的 refreshFrameUsable 执行，
 * 模拟「初始 0×0 / 过小 → 之后被展示或放大」的完整判定链路。
 */
function runDynamicRecovery(cfg) {
  let w = cfg.w0, h = cfg.h0;
  const win = {};
  Object.defineProperty(win, "innerWidth", { get: () => w, configurable: true });
  Object.defineProperty(win, "innerHeight", { get: () => h, configurable: true });
  win.self = {};
  win.top = cfg.isTop ? win.self : { name: "top" };
  if (cfg.crossOrigin) {
    Object.defineProperty(win, "top", {
      get() { throw new Error("SecurityError: cross-origin frame"); },
      configurable: true,
    });
  }

  const isUsable = new Function("window", "MIN_FRAME_W", "MIN_FRAME_H",
    isFrameUsableSrc + "\nreturn isFrameUsable;")(win, MIN_W, MIN_H);
  const state = { frameHidden: !isUsable() };
  let probe = 0;
  const logs = [];
  const refresh = new Function("state", "isFrameUsable", "probeDictInfo", "console", "HT_VERSION",
    refreshSrc + "\nreturn refreshFrameUsable;")(
    state, isUsable, () => { probe++; }, { info: m => logs.push(m) }, "1.5.0"
  );

  refresh();                 // 初始交互（仍不可用）
  w = cfg.w1; h = cfg.h1;    // 模拟 iframe 被展示 / 放大
  refresh();                 // 再次交互
  return { state, probe, logs };
}

const d1 = runDynamicRecovery({ w0: 0, h0: 0, w1: 360, h1: 220, crossOrigin: true });
t("隐藏（0×0）→ 跨域框架 360×220：解除禁用", d1.state.frameHidden === false);
t("隐藏 → 可用的恢复只 probe 1 次", d1.probe === 1, "probe=" + d1.probe);
t("隐藏 → 可用的恢复只打印 1 条日志", d1.logs.length === 1);

const d2 = runDynamicRecovery({ w0: 150, h0: 100, w1: 360, h1: 220 });
t("过小 150×100 → 放大到 360×220：解除禁用", d2.state.frameHidden === false);
t("过小 → 放大：probe 1 次", d2.probe === 1, "probe=" + d2.probe);

const d3 = runDynamicRecovery({ w0: 150, h0: 100, w1: 199, h1: 119 });
t("放大后仍低于阈值（199×119）：保持禁用", d3.state.frameHidden === true);
t("放大后仍低于阈值：0 次 probe", d3.probe === 0, "probe=" + d3.probe);

const d4 = runDynamicRecovery({ w0: 1280, h0: 720, w1: 200, h1: 120, isTop: true });
t("顶层框架：初始即启用，交互不产生 probe", d4.probe === 0, "probe=" + d4.probe);

// 结构：调用点是否完整（只允许 onMouseMove / onMouseUp 两处，避免漏掉某条入口）
t("refreshFrameUsable 仅有 2 处调用（mousemove + mouseup）",
  (src.match(/refreshFrameUsable\(\);/g) || []).length === 2,
  "调用数=" + (src.match(/refreshFrameUsable\(\);/g) || []).length);
t("refreshFrameUsable 先判禁用状态、再判可用性（不可用时零开销早退）",
  refreshSrc.indexOf("state.frameHidden") < refreshSrc.indexOf("isFrameUsable()"));

/* ---------------- B1. positionBubble ---------------- */

console.log("\n[B1] positionBubble() —— 气泡四向边界（P0）");

/** 假元素：记录 style 读写，几何尺寸由 getBoundingClientRect 固定返回 */
function fakeEl(w, h, shown) {
  const st = {};
  let left = "", top = "", display = "none", visibility = "";
  Object.defineProperty(st, "left", { get: () => left, set: v => { left = v; } });
  Object.defineProperty(st, "top", { get: () => top, set: v => { top = v; } });
  Object.defineProperty(st, "display", { get: () => display, set: v => { display = v; } });
  Object.defineProperty(st, "visibility", { get: () => visibility, set: v => { visibility = v; } });
  st._props = {};
  st._imp = {};
  st._removed = [];
  st.setProperty = (k, v, imp) => { st._props[k] = v; st._imp[k] = imp; };
  st.removeProperty = (k) => { delete st._props[k]; st._removed.push(k); };
  return {
    style: st,
    classList: { contains: () => shown },
    getBoundingClientRect: () => ({ width: w, height: h }),
  };
}

function runPositionBubble(cfg) {
  const el = fakeEl(cfg.bw, cfg.bh, cfg.shown);
  const doc = { documentElement: { clientWidth: cfg.vw, clientHeight: cfg.vh } };
  const state = { mouseX: cfg.mx, mouseY: cfg.my };
  const exec = new Function("state", "document", "el",
    positionBubbleSrc + "\npositionBubble(el);");
  exec(state, doc, el);
  return {
    el,
    rect: {
      left: parseFloat(el.style.left),
      top: parseFloat(el.style.top),
      right: parseFloat(el.style.left) + cfg.bw,
      bottom: parseFloat(el.style.top) + cfg.bh,
    },
  };
}

const PAD = 8;

// 情形 1：顶层 1280×720，鼠标贴右边缘（修复前 left=mx+14，right 溢出 97px）
const c1 = runPositionBubble({ vw: 1280, vh: 720, bw: 155, bh: 105, mx: 1258, my: 300, shown: false });
t("右边缘：右边界不超出视口", c1.rect.right <= 1280 - PAD + 0.01, "right=" + c1.rect.right);
t("右边缘：翻转到鼠标左侧（不再贴在右侧外）", c1.rect.right <= 1258, "right=" + c1.rect.right);

// 情形 2：鼠标贴下边缘
const c2 = runPositionBubble({ vw: 1280, vh: 720, bw: 155, bh: 105, mx: 100, my: 700, shown: false });
t("下边缘：下边界不超出视口", c2.rect.bottom <= 720 - PAD + 0.01, "bottom=" + c2.rect.bottom);
t("下边缘：翻转到鼠标上方", c2.rect.bottom <= 700, "bottom=" + c2.rect.bottom);

// 情形 3：常规位置，应保持右下偏移（不被夹紧改变）
const c3 = runPositionBubble({ vw: 1280, vh: 720, bw: 155, bh: 105, mx: 470, my: 310, shown: false });
t("常规位置：左侧偏移保持 +14", c3.rect.left === 484, "left=" + c3.rect.left);
t("常规位置：顶部偏移保持 +14", c3.rect.top === 324, "top=" + c3.rect.top);

// 情形 4：窄 iframe 240×200（P1：max-width 自适应）
const c4 = runPositionBubble({ vw: 240, vh: 200, bw: 155, bh: 105, mx: 230, my: 180, shown: false });
t("窄框架：右边界收在框架内", c4.rect.right <= 240 - PAD + 0.01, "right=" + c4.rect.right);
t("窄框架：下边界收在框架内", c4.rect.bottom <= 200 - PAD + 0.01, "bottom=" + c4.rect.bottom);
t("窄框架：max-width 收窄为 vw-16 = 224px", c4.el.style._props["max-width"] === "224px", JSON.stringify(c4.el.style._props));
t("窄框架：以 important 覆盖（CSS 里是 !important，普通内联不生效）",
  c4.el.style._imp["max-width"] === "important", "imp=" + c4.el.style._imp["max-width"]);

// 情形 5：宽视口不设内联 max-width（回落到 CSS 的 320px）
const c5 = runPositionBubble({ vw: 1280, vh: 720, bw: 155, bh: 105, mx: 40, my: 40, shown: false });
t("宽视口：清除内联 max-width，回落到 CSS 的 320px",
  c5.el.style._removed.indexOf("max-width") >= 0 && !("max-width" in c5.el.style._props),
  "removed=" + JSON.stringify(c5.el.style._removed));

// 情形 6：测量态还原（P0 修复的关键行为）
t("未显示时：测量后 display 还原为空（交回 CSS 的 none）", c1.el.style.display === "", "display=" + c1.el.style.display);
t("未显示时：测量后 visibility 还原为空", c1.el.style.visibility === "", "visibility=" + c1.el.style.visibility);

const c6 = runPositionBubble({ vw: 1280, vh: 720, bw: 155, bh: 105, mx: 40, my: 40, shown: true });
t("已显示时：不切换 display（避免闪烁）", c6.el.style.display === "none", "display=" + c6.el.style.display);

// 情形 7：气泡比视口还宽（无法完整容纳）——至少要贴左上，不能跑到负坐标
const c7 = runPositionBubble({ vw: 100, vh: 80, bw: 120, bh: 60, mx: 95, my: 75, shown: false });
t("极端窄视口：左边界不为负", c7.rect.left >= PAD - 0.01, "left=" + c7.rect.left);
t("极端窄视口：上边界不为负", c7.rect.top >= PAD - 0.01, "top=" + c7.rect.top);

// 情形 8：属性扫描——四向夹紧对所有位置组合成立
let clampOk = true, clampBad = null;
const sizes = [[1280, 720], [240, 200], [360, 640], [800, 400]];
for (const [vw, vh] of sizes) {
  for (const mx of [0, 10, vw / 2, vw - 5, vw]) {
    for (const my of [0, 10, vh / 2, vh - 5, vh]) {
      const r = runPositionBubble({ vw, vh, bw: 155, bh: 105, mx, my, shown: false });
      if (r.rect.left < 0 || r.rect.top < 0) { clampOk = false; clampBad = { vw, vh, mx, my, r: r.rect }; }
      if (r.rect.right > vw + 0.01 || r.rect.bottom > vh + 0.01) {
        // 仅当气泡本身放得下时才要求完全不越界
        if (155 <= vw - 2 * PAD && 105 <= vh - 2 * PAD) { clampOk = false; clampBad = { vw, vh, mx, my, r: r.rect }; }
      }
    }
  }
}
t("穷举 4 种视口 × 25 个鼠标位置：气泡始终不越界", clampOk, JSON.stringify(clampBad));

/* ---------------- 汇总 ---------------- */

console.log("\n" + "=".repeat(58));
console.log("  通过 " + pass + " / " + (pass + fail) + (fail ? "（失败 " + fail + "）" : ""));
console.log("=".repeat(58));
if (fail > 0) process.exit(1);
console.log("iframe 与气泡边界修复：单元测试全部通过 ✓");
