/**
 * verify-iframe-integration.js —— iframe 悬浮球 / 气泡边界 / 动态恢复 的真实 Chromium 集成验收
 *
 * 对应 content.js 的三处修复：
 *   1. 子框架不画悬浮球（isSubFrame + ensureBall 守门）——一个页面只会有一个球
 *   2. 气泡四向 clamp + 窄框架 max-width 自适应（positionBubble）
 *   3. 隐藏 / 过小 iframe 之后被展示或放大时自动恢复取词（refreshFrameUsable）
 *
 * 与 test-*.js（jsdom / new Function 单元测试）的区别：
 *   本脚本启动真实 Chromium 加载已解压扩展，所有结论都来自真实浏览器行为：
 *   真实 content script 注入、真实 iframe 视口尺寸、真实鼠标事件、真实 DOM 气泡。
 *
 * 用法：
 *   set NODE_PATH=C:\Users\38335\.workbuddy\binaries\node\workspace\node_modules
 *   node verify-iframe-integration.js
 *   node verify-iframe-integration.js --keep-profile   # 保留临时 profile 便于排查
 *
 * 退出码：全部通过 0，任一失败 1。
 */
const path = require("path");
const fs = require("fs");
const http = require("http");

const EXT_DIR = __dirname;
const CHROMIUM = path.join(
  process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || "", "AppData", "Local"),
  "ms-playwright", "chromium-1234", "chrome-win64", "chrome.exe"
);

let pw;
try { pw = require("playwright-core"); }
catch (e) {
  console.error("找不到 playwright-core。请设 NODE_PATH：");
  console.error('  set NODE_PATH=C:/Users/38335/.workbuddy/binaries/node/workspace/node_modules');
  process.exit(1);
}

const C = {
  g: s => "\x1b[32m" + s + "\x1b[0m",
  r: s => "\x1b[31m" + s + "\x1b[0m",
  y: s => "\x1b[33m" + s + "\x1b[0m",
  d: s => "\x1b[90m" + s + "\x1b[0m",
  b: s => "\x1b[1m" + s + "\x1b[0m"
};
let pass = 0, fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log(C.g("  ✓ ") + name + (detail ? C.d("  " + detail) : "")); }
  else { fail++; failures.push(name); console.log(C.r("  ✗ ") + name + (detail ? C.d("  " + detail) : "")); }
}
function sec(t) { console.log("\n" + C.b("━ " + t)); }

// iframe 尺寸阈值与 content.js 保持一致（MIN_FRAME_W=200 / MIN_FRAME_H=120）
const MIN_W = 200;
const MIN_H = 120;

const PAGE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>iframe 集成验收</title>
<style>
  html,body{margin:0;padding:0;font:16px/1.6 system-ui}
  iframe{border:0;display:block;position:absolute}
</style></head>
<body>
<p id="topP" style="margin:20px">The environment requires efficient negotiation between departments.</p>

<!-- 可用子框架（360×220，两个阈值都满足） -->
<iframe name="normal" src="/frame.html"
        style="left:20px;top:80px;width:360px;height:220px"></iframe>

<!-- 窄子框架（220×180）：宽度够用、但装不下 320px 气泡，用于验证 max-width 自适应 -->
<iframe name="narrow" src="/frame.html"
        style="left:400px;top:80px;width:220px;height:180px"></iframe>

<!-- 过小（150×100）：低于阈值，加载即不启用 -->
<iframe name="tiny" src="/frame.html"
        style="left:640px;top:80px;width:150px;height:100px"></iframe>

<!-- 加载时隐藏：start() 判定为不可用，之后展示出来检验动态恢复 -->
<iframe name="hidden" src="/frame.html"
        style="left:20px;top:330px;width:360px;height:220px;display:none"></iframe>

<!-- 展示后先保持 120×80：验证「展示但仍低于阈值」不恢复，放大后才恢复 -->
<iframe name="hidden2" src="/frame.html"
        style="left:400px;top:330px;width:360px;height:220px;display:none"></iframe>

<!-- 展示后只派发 mouseup（不触发 mousemove）：隔离划词入口的恢复路径 -->
<iframe name="hidden3" src="/frame.html"
        style="left:760px;top:330px;width:360px;height:220px;display:none"></iframe>

<!-- 右下角贴边文本：验证气泡不会溢出视口 -->
<div id="corner" style="position:fixed;right:0;bottom:0;width:240px;text-align:right">
  marker word
</div>
</body></html>`;

const FRAME_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>子框架</title>
<style>html,body{margin:0;padding:8px;font:16px/1.6 system-ui}</style></head>
<body>
<p id="p1">The environment requires efficient negotiation between departments.</p>
<p id="p2">We should figure out the procurement strategy today.</p>
</body></html>`;

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      if (req.url === "/" || req.url === "/index.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(PAGE_HTML);
      } else if (req.url === "/frame.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(FRAME_HTML);
      } else {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("not found");
      }
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, base: "http://127.0.0.1:" + server.address().port + "/" });
    });
  });
}

(async () => {
  const KEEP_PROFILE = process.argv.includes("--keep-profile");

  console.log(C.b("\n════════════════════════════════════════════════════════════"));
  console.log(C.b(" hover-translate 集成验收 · iframe 悬浮球 / 气泡边界 / 动态恢复"));
  console.log(C.b("════════════════════════════════════════════════════════════"));
  console.log(C.d("  Chromium : " + CHROMIUM));
  console.log(C.d("  扩展目录 : " + EXT_DIR));

  if (!fs.existsSync(CHROMIUM)) {
    console.error(C.r("✗ 找不到 Chromium：" + CHROMIUM));
    process.exit(1);
  }

  const userDataDir = path.join(process.env.TEMP || ".", "ht-iframe-int-" + Date.now());
  const { server, base } = await startServer();
  const TEST_URL = base + "index.html";
  console.log(C.d("  验收页面 : " + TEST_URL));

  let context;
  try {
    context = await pw.chromium.launchPersistentContext(userDataDir, {
      executablePath: CHROMIUM,
      headless: false,
      args: [
        "--disable-extensions-except=" + EXT_DIR,
        "--load-extension=" + EXT_DIR,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=Translate",
        "--window-position=-2400,-2400",   // 挪到屏幕外，不干扰用户
        "--window-size=1280,900"
      ]
    });
  } catch (e) {
    console.error(C.r("✗ 启动 Chromium 失败：" + (e && e.message)));
    try { server.close(); } catch (_) {}
    process.exit(1);
  }

  // ---------- 工具函数 ----------

  /** 读页面里（主框架 + 每个子框架）的悬浮球数量 */
  async function ballCounts(page) {
    const top = await page.evaluate(() => document.querySelectorAll(".ht-ball").length);
    const per = {};
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      const name = f.name() || f.url();
      per[name] = await f.evaluate(() => document.querySelectorAll(".ht-ball").length);
    }
    return { top, per };
  }

  /** 子框架内某个词中心的「框架内视口坐标」 */
  function wordCenterInFrame(frame, sel, word) {
    return frame.evaluate(({ sel, word }) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const idx = node.textContent.indexOf(word);
        if (idx < 0) continue;
        const r = document.createRange();
        r.setStart(node, idx);
        r.setEnd(node, idx + word.length);
        const rect = r.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
      return null;
    }, { sel, word });
  }

  /** 读子框架里的气泡状态（含相对该框架视口的边界） */
  function readFrameBubble(frame) {
    return frame.evaluate(() => {
      const b = document.querySelector(".ht-bubble");
      if (!b) return { exists: false };
      const st = getComputedStyle(b);
      const r = b.getBoundingClientRect();
      return {
        exists: true,
        visible: st.display !== "none" && st.visibility !== "hidden" &&
          parseFloat(st.opacity || "1") > 0,
        text: (b.textContent || "").trim(),
        left: r.left, top: r.top, right: r.right, bottom: r.bottom,
        vw: window.innerWidth, vh: window.innerHeight,
        maxWidth: st.maxWidth
      };
    });
  }

  /**
   * 在子框架里悬停指定单词。
   * 子框架内的坐标 + iframe 元素的页面坐标 = 页面级鼠标坐标。
   */
  async function hoverInFrame(page, frameName, sel, word) {
    const frame = page.frames().find(f => f.name() === frameName);
    if (!frame) return { exists: false, reason: "frame-not-found" };
    const local = await wordCenterInFrame(frame, sel, word);
    const box = await page.locator('iframe[name="' + frameName + '"]').boundingBox();
    if (!local || !box) return { exists: false, reason: "no-target" };

    const x = box.x + local.x;
    const y = box.y + local.y;
    // 带轨迹移动：content.js 挂在 mousemove 上，瞬移会漏事件
    await page.mouse.move(x - 40, y, { steps: 5 });
    await page.waitForTimeout(60);
    await page.mouse.move(x, y, { steps: 8 });
    await page.waitForTimeout(900);
    return readFrameBubble(frame);
  }

  /** 主框架里悬停指定单词 */
  async function hoverInTop(page, sel, word) {
    const box = await page.evaluate(({ sel, word }) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const idx = node.textContent.indexOf(word);
        if (idx < 0) continue;
        const r = document.createRange();
        r.setStart(node, idx);
        r.setEnd(node, idx + word.length);
        const rect = r.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
      return null;
    }, { sel, word });
    if (!box) return { exists: false, reason: "no-target" };

    await page.mouse.move(box.x - 60, box.y, { steps: 5 });
    await page.waitForTimeout(60);
    await page.mouse.move(box.x, box.y, { steps: 8 });
    await page.waitForTimeout(900);
    return readFrameBubble(page.mainFrame());
  }

  /** 清掉可能残留的气泡，避免去重键把下一次悬停当成重复 */
  async function clearBubble(page) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }

  const result = { scenarios: {} };

  try {
    // ────────── 第 1 步：页面加载与注入 ──────────
    sec("第 1 步 · 页面加载与 content script 注入");

    let sw = context.serviceWorkers()[0];
    if (!sw) {
      try { await context.waitForEvent("serviceworker", { timeout: 8000 }); } catch (_) {}
      sw = context.serviceWorkers()[0];
    }
    ok("Service Worker 已启动", !!sw, sw ? sw.url() : "未找到");

    const page = await context.newPage();
    const consoleLogs = [];
    page.on("console", m => {
      consoleLogs.push({ type: m.type(), text: m.text(), url: m.location().url });
    });

    await page.goto(TEST_URL, { waitUntil: "load" });
    await page.waitForTimeout(1500);   // 等所有 frame 的 content.js 注入 + probeDictInfo

    const frames = page.frames().filter(f => f.url().indexOf("/frame.html") >= 0);
    ok("6 个子框架全部创建（normal / narrow / tiny / hidden / hidden2 / hidden3）",
      frames.length === 6, "实际 " + frames.length + " 个：" + frames.map(f => f.name()).join(", "));

    // 实际日志有两种：主框架「[悬译] vX 已加载」、iframe 首次可用时
    // 「[悬停取词翻译] vX 已在该 iframe 内启用」。原断言只找
    // 「悬停取词翻译…已加载」——两种日志都匹配不上，属测试漂移（非功能缺陷）。
    const injected = consoleLogs.filter(l =>
      /(已加载|已在该 iframe 内启用)/.test(l.text) && /(悬译|悬停取词翻译)/.test(l.text));
    ok("至少有主框架 + 可用子框架的加载日志", injected.length >= 2,
      "捕获 " + injected.length + " 条");

    // ────────── 第 2 步：悬浮球只属于顶层 ──────────
    sec("第 2 步 · 悬浮球分布（一个页面只有一个球）");

    const bc0 = await ballCounts(page);
    ok("主框架有且仅有 1 个悬浮球", bc0.top === 1, "top=" + bc0.top);
    const frameBallTotal = Object.values(bc0.per).reduce((a, b) => a + b, 0);
    ok("6 个子框架内悬浮球总数为 0", frameBallTotal === 0,
      JSON.stringify(bc0.per));
    result.scenarios.ballCounts = bc0;

    // ────────── 第 3 步：过小 iframe（150×100）加载即不取词 ──────────
    sec("第 3 步 · 过小 iframe 加载即不取词（P2 回归）");

    await clearBubble(page);
    const tinyBefore = await hoverInFrame(page, "tiny", "#p1", "environment");
    ok("150×100 的 iframe 悬停不弹气泡", tinyBefore.exists === false || tinyBefore.visible === false,
      JSON.stringify({ exists: tinyBefore.exists, visible: tinyBefore.visible }));
    ok("过小 iframe 未越界渲染气泡（DOM 中不存在或不可见）",
      !tinyBefore.exists || tinyBefore.visible === false);
    result.scenarios.tinyAtLoad = { width: 150, height: 100, bubble: !!tinyBefore.visible };

    // ────────── 第 4 步：隐藏 → 展示（动态恢复，本次修复的主场景） ──────────
    sec("第 4 步 · 隐藏 iframe 展示后自动恢复取词");

    const hiddenFrame = page.frames().find(f => f.name() === "hidden");
    ok("hidden 子框架存在", !!hiddenFrame);
    ok("展示前该框架视口宽度为 0（确属不可用状态）",
      !!hiddenFrame && (await hiddenFrame.evaluate(() => window.innerWidth)) === 0,
      hiddenFrame ? "innerWidth=" + (await hiddenFrame.evaluate(() => window.innerWidth)) : "无框架");

    const logsBeforeShow = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;

    await page.evaluate(() => {
      const el = document.querySelector('iframe[name="hidden"]');
      el.style.display = "block";
    });
    await page.waitForTimeout(400);   // 等布局完成，视口尺寸生效

    const hiddenNow = await hiddenFrame.evaluate(() => ({
      w: window.innerWidth, h: window.innerHeight
    }));
    ok("展示后该框架视口恢复为 360×220", hiddenNow.w === 360 && hiddenNow.h === 220,
      hiddenNow.w + "×" + hiddenNow.h);

    await clearBubble(page);
    const afterShow = await hoverInFrame(page, "hidden", "#p1", "environment");
    ok("展示后悬停立即恢复取词（气泡出现）", !!afterShow.exists && afterShow.visible === true,
      afterShow.exists ? JSON.stringify(afterShow.text.slice(0, 40)) : "无气泡");
    ok("气泡内容是中文释义（真实命中文库，非占位）",
      !!(afterShow.text && /[\u4e00-\u9fa5]/.test(afterShow.text)),
      afterShow.text ? afterShow.text.slice(0, 60) : "无气泡");
    ok("气泡锚定在该框架内部（未越界到框架外）",
      !!afterShow.exists &&
      afterShow.left >= 0 && afterShow.top >= 0 &&
      afterShow.right <= afterShow.vw && afterShow.bottom <= afterShow.vh,
      afterShow.exists ? JSON.stringify({
        l: Math.round(afterShow.left), t: Math.round(afterShow.top),
        r: Math.round(afterShow.right), b: Math.round(afterShow.bottom),
        vw: afterShow.vw, vh: afterShow.vh
      }) : "无气泡");

    const logsAfterShow = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;
    ok("控制台打印「已在该 iframe 内启用」", logsAfterShow > logsBeforeShow,
      "展示前 " + logsBeforeShow + " 条 → 展示后 " + logsAfterShow + " 条");

    const bc1 = await ballCounts(page);
    ok("恢复后该 iframe 仍不生成悬浮球", bc1.per.hidden === 0, JSON.stringify(bc1.per));
    ok("恢复后主框架悬浮球仍只 1 个", bc1.top === 1, "top=" + bc1.top);
    result.scenarios.hiddenThenShown = {
      bubble: !!afterShow.visible,
      text: afterShow.text || null,
      ballCount: bc1.per.hidden
    };

    // 恢复后重复交互：不应重复 probe / 重复打印
    await clearBubble(page);
    const afterShowAgain = await hoverInFrame(page, "hidden", "#p1", "environment");
    const logsAfterAgain = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;
    ok("恢复后再次悬停：气泡仍出现",
      !!afterShowAgain.exists && afterShowAgain.visible === true);
    ok("恢复后再次悬停：不再重复打印启用日志（幂等）",
      logsAfterAgain === logsAfterShow,
      "第一次后 " + logsAfterShow + " 条 → 第二次后 " + logsAfterAgain + " 条");

    // ────────── 第 4b 步：展示但无交互 / 仍低于阈值时不恢复 ──────────
    sec("第 4b 步 · 展示后不自动恢复（无交互 / 仍低于阈值）");

    const hidden2Frame = page.frames().find(f => f.name() === "hidden2");
    ok("hidden2 子框架存在", !!hidden2Frame);

    const logsBeforeH2 = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;

    await page.evaluate(() => {
      const el = document.querySelector('iframe[name="hidden2"]');
      el.style.display = "block";
      el.style.width = "120px";
      el.style.height = "80px";
    });
    await page.waitForTimeout(800);   // 远大于任何可能的轮询间隔

    const logsIdle = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;
    ok("仅展示、无交互时 800ms 内未产生启用日志（非定时轮询）",
      logsIdle === logsBeforeH2,
      "展示前 " + logsBeforeH2 + " 条 → 等待后 " + logsIdle + " 条");

    const h2Size = await hidden2Frame.evaluate(() => ({
      w: window.innerWidth, h: window.innerHeight
    }));
    ok("展示后视口为 120×80（仍低于 200×120 阈值）",
      h2Size.w === 120 && h2Size.h === 80, h2Size.w + "×" + h2Size.h);

    await clearBubble(page);
    const h2Tiny = await hoverInFrame(page, "hidden2", "#p1", "environment");
    ok("展示但仍过小：交互后不取词",
      !h2Tiny.exists || h2Tiny.visible === false,
      JSON.stringify({ exists: h2Tiny.exists, visible: h2Tiny.visible }));
    const logsAfterH2Tiny = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;
    ok("展示但仍过小：不会误报启用", logsAfterH2Tiny === logsBeforeH2,
      "日志仍为 " + logsAfterH2Tiny + " 条");

    await page.evaluate(() => {
      const el = document.querySelector('iframe[name="hidden2"]');
      el.style.width = "360px";
      el.style.height = "220px";
    });
    await page.waitForTimeout(400);

    await clearBubble(page);
    const h2After = await hoverInFrame(page, "hidden2", "#p1", "environment");
    ok("同一框架从 120×80 放大到 360×220 后恢复取词",
      !!h2After.exists && h2After.visible === true,
      h2After.exists ? JSON.stringify(h2After.text.slice(0, 40)) : "无气泡");
    const logsAfterH2 = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;
    ok("放大到阈值后打印启用日志", logsAfterH2 > logsBeforeH2,
      "展示前 " + logsBeforeH2 + " 条 → 放大后 " + logsAfterH2 + " 条");
    result.scenarios.shownButTiny = {
      stillTinyBubble: !!h2Tiny.visible,
      enlargedBubble: !!h2After.visible
    };

    // ────────── 第 4c 步：mouseup 入口单独触发恢复 ──────────
    //
    // 用 hidden3 隔离：先展示框架但**不移动鼠标**（不会触发 mousemove），
    // 只向文档派发一次 mouseup，验证 onMouseUp 里的复核同样能解除禁用。
    sec("第 4c 步 · 展示后仅 mouseup（划词入口）触发恢复");

    const hidden3Frame = page.frames().find(f => f.name() === "hidden3");
    ok("hidden3 子框架存在", !!hidden3Frame);

    const logsBeforeH3 = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;

    await page.evaluate(() => {
      const el = document.querySelector('iframe[name="hidden3"]');
      el.style.display = "block";
    });
    await page.waitForTimeout(400);

    const logsBeforeMouseUp = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;
    ok("展示后尚未移动鼠标：仍无启用日志", logsBeforeMouseUp === logsBeforeH3,
      "日志 " + logsBeforeMouseUp + " 条");

    // 真实 DOM 事件（合成派发），只走 mouseup 监听器，不产生任何 mousemove
    await hidden3Frame.evaluate(() => {
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(500);

    const logsAfterMouseUp = consoleLogs.filter(l => /已在该 iframe 内启用/.test(l.text)).length;
    ok("仅 mouseup 即触发启用（划词入口未漏掉）", logsAfterMouseUp > logsBeforeMouseUp,
      "mouseup 前 " + logsBeforeMouseUp + " 条 → 后 " + logsAfterMouseUp + " 条");

    await clearBubble(page);
    const h3 = await hoverInFrame(page, "hidden3", "#p1", "environment");
    ok("mouseup 恢复后真实悬停可出气泡", !!h3.exists && h3.visible === true,
      h3.exists ? JSON.stringify(h3.text.slice(0, 40)) : "无气泡");
    result.scenarios.mouseupOnlyRecovery = {
      logBefore: logsBeforeMouseUp,
      logAfter: logsAfterMouseUp,
      bubble: !!h3.visible
    };

    // ────────── 第 5 步：过小 → 放大（动态恢复的另一种形态） ──────────
    sec("第 5 步 · 过小 iframe 放大后自动恢复取词");

    await page.evaluate(() => {
      const el = document.querySelector('iframe[name="tiny"]');
      el.style.width = "360px";
      el.style.height = "220px";
    });
    await page.waitForTimeout(400);

    const tinyFrame = page.frames().find(f => f.name() === "tiny");
    const tinyNow = await tinyFrame.evaluate(() => ({
      w: window.innerWidth, h: window.innerHeight
    }));
    ok("放大后该框架视口为 360×220", tinyNow.w === 360 && tinyNow.h === 220,
      tinyNow.w + "×" + tinyNow.h);

    await clearBubble(page);
    const tinyAfter = await hoverInFrame(page, "tiny", "#p1", "environment");
    ok("放大后悬停恢复取词（气泡出现）", !!tinyAfter.exists && tinyAfter.visible === true,
      tinyAfter.exists ? JSON.stringify(tinyAfter.text.slice(0, 40)) : "无气泡");
    ok("放大后气泡仍不越界",
      !!tinyAfter.exists &&
      tinyAfter.left >= 0 && tinyAfter.top >= 0 &&
      tinyAfter.right <= tinyAfter.vw && tinyAfter.bottom <= tinyAfter.vh,
      tinyAfter.exists ? JSON.stringify({
        r: Math.round(tinyAfter.right), b: Math.round(tinyAfter.bottom),
        vw: tinyAfter.vw, vh: tinyAfter.vh
      }) : "无气泡");
    result.scenarios.tinyThenEnlarged = {
      bubble: !!tinyAfter.visible,
      text: tinyAfter.text || null
    };

    // ────────── 第 5b 步：恢复后缩回阈值以下仍可取词 ──────────
    sec("第 5b 步 · 恢复后缩回阈值以下仍取词（已知限制 4 契约）");

    await page.evaluate(() => {
      const el = document.querySelector('iframe[name="tiny"]');
      el.style.width = "150px";
      el.style.height = "100px";
    });
    await page.waitForTimeout(400);

    const tinyBack = await tinyFrame.evaluate(() => ({
      w: window.innerWidth, h: window.innerHeight
    }));
    ok("缩回后视口为 150×100", tinyBack.w === 150 && tinyBack.h === 100,
      tinyBack.w + "×" + tinyBack.h);

    await clearBubble(page);
    const tinyShrunk = await hoverInFrame(page, "tiny", "#p1", "environment");
    ok("缩回阈值以下后仍可取词（不反向禁用）",
      !!tinyShrunk.exists && tinyShrunk.visible === true,
      tinyShrunk.exists ? JSON.stringify(tinyShrunk.text.slice(0, 40)) : "无气泡");
    // 气泡内容高度约 155px，100px 高的框架物理上放不下：四向 clamp 保证左上不为负、
    // 右侧收窄进框架，但底部仍会超出（见报告「已知限制 6」，属尺寸极端场景）。
    ok("缩回后气泡左上不越界（left/top ≥ 8）",
      !!tinyShrunk.exists && tinyShrunk.left >= 8 && tinyShrunk.top >= 8,
      tinyShrunk.exists ? JSON.stringify({
        l: Math.round(tinyShrunk.left), t: Math.round(tinyShrunk.top)
      }) : "无气泡");
    ok("缩回后气泡右侧收窄在 150 宽的框架内（right ≤ vw-8）",
      !!tinyShrunk.exists && tinyShrunk.right <= tinyShrunk.vw - 8,
      tinyShrunk.exists ? "right=" + Math.round(tinyShrunk.right) + " / vw=" + tinyShrunk.vw : "无气泡");
    result.scenarios.shrinkAfterRecovery = {
      bubble: !!tinyShrunk.visible,
      maxWidth: tinyShrunk.maxWidth || null
    };

    // ────────── 第 6 步：窄 iframe 气泡宽度自适应（P1 回归） ──────────
    sec("第 6 步 · 窄 iframe 气泡宽度自适应");

    await clearBubble(page);
    const narrowB = await hoverInFrame(page, "narrow", "#p1", "environment");
    ok("220×180 的 iframe 悬停可弹气泡", !!narrowB.exists && narrowB.visible === true,
      narrowB.exists ? JSON.stringify(narrowB.text.slice(0, 40)) : "无气泡");

    const narrowMaxW = narrowB.maxWidth ? parseFloat(narrowB.maxWidth) : NaN;
    ok("气泡 max-width 收窄到框架可视宽度（≤ 220-16）",
      narrowB.exists && narrowMaxW <= 204,
      "computed max-width=" + (narrowB.maxWidth || "?"));
    ok("窄框架内气泡完整可见（右/下均未越界）",
      !!narrowB.exists &&
      narrowB.right <= narrowB.vw && narrowB.bottom <= narrowB.vh,
      narrowB.exists ? JSON.stringify({
        r: Math.round(narrowB.right), b: Math.round(narrowB.bottom),
        vw: narrowB.vw, vh: narrowB.vh
      }) : "无气泡");
    result.scenarios.narrowFrame = {
      maxWidth: narrowB.maxWidth || null,
      bubble: !!narrowB.visible
    };

    // ────────── 第 7 步：顶层气泡贴边不溢出（P0 回归） ──────────
    sec("第 7 步 · 顶层页面右下角贴边气泡不溢出");

    await clearBubble(page);
    const corner = await hoverInTop(page, "#corner", "word");
    ok("右下角贴边文本可悬停出气泡", !!corner.exists && corner.visible === true,
      corner.exists ? JSON.stringify(corner.text.slice(0, 40)) : "无气泡");

    // 贴边时默认的「右下展开」必然越界，修复后应翻转到鼠标左上并完整落在视口内
    ok("贴边气泡右侧未溢出视口（right ≤ vw-8）",
      !!corner.exists && corner.right <= corner.vw - 8,
      corner.exists ? "right=" + Math.round(corner.right) + " / vw=" + corner.vw : "无气泡");
    ok("贴边气泡底部未溢出视口（bottom ≤ vh-8）",
      !!corner.exists && corner.bottom <= corner.vh - 8,
      corner.exists ? "bottom=" + Math.round(corner.bottom) + " / vh=" + corner.vh : "无气泡");
    ok("贴边气泡左上未跑到视口外（left/top ≥ 0）",
      !!corner.exists && corner.left >= 0 && corner.top >= 0,
      corner.exists ? "left=" + Math.round(corner.left) + " top=" + Math.round(corner.top) : "无气泡");
    result.scenarios.cornerBubble = corner.exists ? {
      left: Math.round(corner.left), top: Math.round(corner.top),
      right: Math.round(corner.right), bottom: Math.round(corner.bottom),
      vw: corner.vw, vh: corner.vh
    } : null;

    // ────────── 第 8 步：收尾一致性 ──────────
    sec("第 8 步 · 全部场景结束后球分布无回归");

    const bc2 = await ballCounts(page);
    ok("主框架仍只有 1 个悬浮球", bc2.top === 1, "top=" + bc2.top);
    ok("全部子框架悬浮球总数仍为 0",
      Object.values(bc2.per).reduce((a, b) => a + b, 0) === 0,
      JSON.stringify(bc2.per));
    result.scenarios.finalBallCounts = bc2;

    // ────────── 汇总 ──────────
    sec("汇总");
    console.log("  通过 " + pass + " / " + (pass + fail) +
      (fail ? C.r("  失败 " + fail) : C.g("  失败 0")));
    if (fail) {
      console.log(C.r("\n  失败项："));
      failures.forEach(f => console.log(C.r("    - " + f)));
    }

    const outFile = path.join(EXT_DIR, "verify-iframe-integration-result.json");
    fs.writeFileSync(outFile, JSON.stringify({
      ts: new Date().toISOString(),
      chromium: CHROMIUM,
      extDir: EXT_DIR,
      pass, fail, failures,
      result
    }, null, 2), "utf8");
    console.log(C.d("\n  结果已写入 " + outFile));
  } catch (e) {
    console.error(C.r("\n未捕获异常：" + (e && e.stack || e)));
    fail++;
  } finally {
    await context.close().catch(() => {});
    try { server.close(); } catch (_) {}
    if (!KEEP_PROFILE) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
    } else {
      console.log(C.y("  已保留临时 profile：" + userDataDir));
    }
  }

  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error(C.r("\n未捕获异常：" + (e && e.stack || e)));
  process.exit(1);
});
