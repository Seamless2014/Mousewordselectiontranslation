/**
 * 选段翻译优先级校验（修复「选段译文被悬停单词气泡覆盖」）。
 *
 * 背景：单选段与悬停共用 state.reqSeq。拖选整段后松手，悬停防抖仍会触发一次
 * 单词查询并自增 reqSeq，稍后返回的整段译文被当成过期响应丢弃，用户看到的是
 * 一个单词释义。修复方式：选段用独立令牌 selectionSeq 认领请求，等待期间
 * 置 selectionPending 暂停悬停取词。
 *
 * 运行：node test-selection.js
 */
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
const src = fs.readFileSync(path.join(DIR, "content.js"), "utf8");
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log("  ✓ " + n); } else { fail++; console.log("  ✗ " + n + (x ? " → " + x : "")); } };

console.log("=".repeat(58));
console.log("选段翻译优先级校验");
console.log("=".repeat(58));

/** 按函数名从源码中截取函数体（花括号计数）。 */
function extract(source, name) {
  const start = source.indexOf("function " + name + "(");
  if (start < 0) throw new Error("未找到函数: " + name);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") { depth--; if (depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error("括号不匹配: " + name);
}

const attemptSrc = extract(src, "attemptTranslate");
const endSelSrc = extract(src, "endSelection");

// --- 1. 结构约束 ---
console.log("\n[结构]");
t("state 新增 selectionSeq", /selectionSeq:\s*0/.test(src));
t("state 新增 selectionPending", /selectionPending:\s*false/.test(src));
t("state 新增 selectionTimer（兜底计时器）", /selectionTimer:\s*null/.test(src));
t("attemptTranslate 在取词前检查 selectionPending",
  attemptSrc.indexOf("state.selectionPending") > -1 &&
  attemptSrc.indexOf("state.selectionPending") < attemptSrc.indexOf("wordAtPoint("));
t("requestOnlineWithContext 用选段令牌判活，而非 reqSeq",
  /function requestOnlineWithContext\(msgPayload, cacheKey, seq, token\)/.test(src) &&
  /token !== state\.selectionSeq/.test(extract(src, "requestOnlineWithContext")));
t("选段请求不再以 reqSeq 判活（避免被悬停自增打断）",
  !/seq !== state\.reqSeq/.test(extract(src, "requestOnlineWithContext")));
t("选段开始时清零兜底计时器并置 pending",
  /state\.selectionPending = true[\s\S]{0,200}setTimeout\([\s\S]{0,200}15000/.test(src));
t("Esc 会作废选段令牌并解除压制",
  /e\.key === "Escape"[\s\S]{0,260}state\.selectionSeq\+\+[\s\S]{0,160}selectionPending = false/.test(src));

// --- 2. attemptTranslate 行为：等待期间不取词 ---
console.log("\n[行为]");

function runAttempt(state, opts) {
  const calls = { word: 0, hide: 0, translate: 0 };
  const fn = new Function(
    "state", "document", "wordAtPoint", "scheduleHide", "translateWord",
    attemptSrc + "\nreturn attemptTranslate;"
  )(
    state,
    { elementFromPoint: () => null, documentElement: {} },
    () => { calls.word++; return { word: "hello", phrases: [] }; },
    () => { calls.hide++; },
    () => { calls.translate++; return Promise.resolve(); }
  );
  fn(10, 10);
  return calls;
}

const pending = runAttempt({
  selectionPending: true, currentWord: null, bubble: null, mouseX: 0, mouseY: 0
});
t("selectionPending=true 时不查词", pending.word === 0, "wordAtPoint 调用 " + pending.word + " 次");
t("selectionPending=true 时不收起气泡（保住加载态）", pending.hide === 0);

const free = runAttempt({
  selectionPending: false, currentWord: null, bubble: null, mouseX: 0, mouseY: 0
});
t("selectionPending=false 时正常取词", free.word === 1, "wordAtPoint 调用 " + free.word + " 次");

// --- 3. endSelection 令牌语义 ---
console.log("\n[令牌]");
function runEnd(state, token) {
  const fn = new Function("state", "clearTimeout",
    endSelSrc + "\nreturn endSelection;")(state, () => {});
  fn(token);
  return state;
}

const s1 = runEnd({ selectionSeq: 3, selectionPending: true, selectionTimer: 1 }, 3);
t("令牌一致：解除悬停压制", s1.selectionPending === false);
t("令牌一致：清理兜底计时器", s1.selectionTimer === null);

const s2 = runEnd({ selectionSeq: 5, selectionPending: true, selectionTimer: 1 }, 3);
t("令牌过期：不解除压制（已被更新的选段接管）", s2.selectionPending === true);

// --- 4. 双击区间选段手势 ---
console.log("\n[双击手势]");

const dblSrc = extract(src, "onDblClick");
const isRangeSrc = extract(src, "isRangeDblClick");
const winMs = Number((/DBL_EXTEND_WINDOW\s*=\s*(\d+)/.exec(src) || [])[1]);
const minDist = Number((/DBL_MIN_DISTANCE\s*=\s*(\d+)/.exec(src) || [])[1]);
const selectBetweenSrc = extract(src, "selectBetween");

t("常量 DBL_EXTEND_WINDOW / DBL_MIN_DISTANCE 存在",
  winMs === 1500 && minDist === 8, winMs + " / " + minDist);
t("已注册 dblclick 监听（捕获阶段）",
  /document\.addEventListener\("dblclick", onDblClick, true\)/.test(src));
t("Shift+双击 不介入，交回浏览器原生扩选",
  /e\.shiftKey[\s\S]{0,80}state\.dblAnchor = null;[\s\S]{0,20}return;/.test(dblSrc));
t("第二次双击后把区间写成选区并发起选段查询",
  /selectBetween\(anchor, caret\)/.test(dblSrc) && /setTimeout\(querySelection, 0\)/.test(dblSrc));
t("选区两端按词边界外扩（双击首尾词即覆盖整段）",
  /while \(start > 0 && isWordChar\(at\[start - 1\]\)\) start--;/.test(selectBetweenSrc) &&
  /while \(end < bt\.length && isWordChar\(bt\[end\]\)\) end\+\+;/.test(selectBetweenSrc));
t("滚动后丢弃双击锚点（旧坐标失效）",
  /function onScroll\(\) \{[\s\S]{0,200}state\.dblAnchor = null/.test(src));

function runIsRange(anchor, now, x, y) {
  const fn = new Function("DBL_EXTEND_WINDOW", "DBL_MIN_DISTANCE",
    isRangeSrc + "\nreturn isRangeDblClick;")(winMs, minDist);
  return fn(anchor, now, x, y);
}
const A0 = { node: {}, offset: 0, x: 100, y: 100, time: 1000 };
t("无锚点：不构成手势", runIsRange(null, 1100, 200, 100) === false);
t("窗口内且位移足够：构成手势", runIsRange(A0, 1100, 200, 100) === true);
t("原地重复双击：不构成手势", runIsRange(A0, 1100, 103, 102) === false);
t("超出时间窗：不构成手势", runIsRange(A0, 4000, 300, 100) === false);
t("仅纵向位移足够也算", runIsRange(A0, 1200, 102, 160) === true);

console.log("\n  通过 " + pass + " / " + (pass + fail));
process.exit(fail ? 1 : 0);
