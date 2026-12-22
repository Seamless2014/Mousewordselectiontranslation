/**
 * 生成 Chrome Web Store 截图（1280×800 × 5 张）。
 *
 * 为什么单独做成脚本：
 *   商店截图必须反映当前版本真实界面（角标、语言、离线状态都会随版本变），
 *   手工截图很快过期。这里用真机 Chromium 加载扩展、用自建英文文章页取景，
 *   不依赖任何第三方版权内容，也不需要联网（EN→EN / EN→ZH 都是离线词库）。
 *
 * 输出：demo-shots/store/*.png（demo-shots/ 已在 .gitignore 中，不入库）
 * 运行：node make-store-shots.js
 */
const path = require("path");
const fs = require("fs");
const http = require("http");
const pw = require("playwright-core");

const EXT_DIR = __dirname;
const CHROMIUM = path.join(process.env.LOCALAPPDATA || "", "ms-playwright", "chromium-1234", "chrome-win64", "chrome.exe");
const OUT = path.join(EXT_DIR, "demo-shots", "store");
const W = 1280, H = 800;

const ARTICLE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Reading English, uninterrupted</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font:20px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI",Georgia,serif;
       color:#1f2328;background:#fbfcfd}
  .wrap{max-width:1040px;margin:0 auto;padding:64px 72px}
  .kicker{font:600 13px/1 -apple-system,"Segoe UI",sans-serif;letter-spacing:.14em;
          text-transform:uppercase;color:#4a8cff}
  h1{font:700 46px/1.25 Georgia,serif;margin:14px 0 10px;letter-spacing:-.5px}
  .meta{font:14px/1.6 -apple-system,"Segoe UI",sans-serif;color:#8b93a2;margin-bottom:34px}
  p{margin:0 0 22px;max-width:860px}
  .hl{background:linear-gradient(transparent 62%, #e8f0ff 62%);padding:0 2px}
  #phrase{white-space:nowrap}
</style></head><body><div class="wrap">
  <div class="kicker">Field notes</div>
  <h1>Reading English, uninterrupted</h1>
  <div class="meta">No tab switching · No copy-paste · 8 min read</div>
  <p>Teams that read across languages rarely fail because of grammar. They fail because
     every unknown word costs a context switch: select, copy, open a tab, paste, read,
     come back, find the line again.</p>
  <p>What if the definition simply appeared where your eyes already are? Hover
     <span id="w1" class="hl">efficiency</span> in this sentence and the answer arrives
     in place, then disappears when you move on.</p>
  <p>Good writing rewards precision. A reader who checks a single word — say
     <span id="w2" class="hl">manuscript</span> — should not lose the paragraph they were
     holding in their head.</p>
  <p>Collocations are harder than single words. Shipping good docs used to be a grind;
     with the right tooling it becomes a <span id="w3" class="hl">piece of cake</span> —
     the whole phrase carries the meaning.</p>
  <p>That is the entire idea: keep the reader in the text.</p>
</div></body></html>`;

function startServer() {
  return new Promise(resolve => {
    const s = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(ARTICLE);
    });
    s.listen(0, "127.0.0.1", () => resolve({ s, base: "http://127.0.0.1:" + s.address().port + "/" }));
  });
}

function ensureOut() {
  fs.mkdirSync(OUT, { recursive: true });
}

(async () => {
  ensureOut();
  const { s, base } = await startServer();
  const context = await pw.chromium.launchPersistentContext(
    path.join(process.env.TEMP || ".", "ht-shots-" + Date.now()), {
      executablePath: CHROMIUM, headless: false, viewport: { width: W, height: H },
      args: ["--disable-extensions-except=" + EXT_DIR, "--load-extension=" + EXT_DIR,
        "--no-first-run", "--no-default-browser-check", "--disable-features=Translate",
        "--hide-scrollbars", "--force-device-scale-factor=1",
        "--window-position=-2400,-2400", "--window-size=" + W + "," + H]
    });

  let sw = context.serviceWorkers()[0];
  if (!sw) { try { await context.waitForEvent("serviceworker", { timeout: 8000 }); } catch (_) {} sw = context.serviceWorkers()[0]; }
  if (!sw) throw new Error("扩展未加载");
  const id = new URL(sw.url()).host;

  const setCfg = cfg => sw.evaluate(c => new Promise(r => chrome.storage.sync.set(c, r)), cfg);
  const page = await context.newPage();
  await page.setViewportSize({ width: W, height: H });
  await page.goto(base);
  await page.waitForTimeout(300);

  async function hoverShot(sel, file, xRatio) {
    await page.mouse.move(4, 4, { steps: 2 });
    await page.waitForTimeout(200);
    const box = await page.locator(sel).boundingBox();
    const ratio = typeof xRatio === "number" ? xRatio : 0.5;
    await page.mouse.move(box.x - 26, box.y + box.height / 2, { steps: 4 });
    await page.mouse.move(box.x + box.width * ratio, box.y + box.height / 2, { steps: 6 });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(OUT, file) });
    const text = await page.evaluate(() => {
      const b = document.querySelector(".ht-bubble");
      return b && b.classList.contains("ht-show") ? b.innerText.replace(/\s+/g, " ").trim() : "";
    });
    return text;
  }

  // 1) EN→EN：英文释义 + Offline 角标
  await setCfg({ uiLang: "en", targetLang: "en", onlineFallback: false, hoverDelay: 120, showBall: false, enableSelection: true });
  const t1 = await hoverShot("#w1", "01-hover-definition.png");
  console.log("01:", t1.slice(0, 60));

  // 2) EN→ZH：中文释义 + 音标
  await setCfg({ targetLang: "zh-CN" });
  const t2 = await hoverShot("#w2", "02-hover-chinese.png");
  console.log("02:", t2.slice(0, 60));

  // 3) 词组：整体命中，而不是逐词硬译
  const t3 = await hoverShot("#w3", "03-hover-phrase.png", 0.12);
  console.log("03:", t3.slice(0, 60));

  // 4) 设置面板（英文）
  await setCfg({ uiLang: "en", targetLang: "en" });
  await shotPopup(id, "04-popup-en.png", {
    title: "Everything one hover away",
    bullets: ["Hover word or phrase", "Offline dictionary first", "Word book, export to CSV"]
  });
  // 5) 设置面板（日语界面），展示 10 种界面/释义语言
  await setCfg({ uiLang: "ja", targetLang: "ja" });
  await shotPopup(id, "05-popup-languages.png", {
    title: "10 interface & target languages",
    bullets: ["简体 / 繁體 / English / 日本語", "Français / Español / Русский", "한국어 / Português / Ελληνικά"]
  });

  /**
   * 合成 popup 宣传图：1280×800 画布，左侧文案 + 右侧真实 popup 卡片。
   *
   * 为什么不直接截 popup 页面：popup 只有 292px 宽，直接放进 1280×800 会显得
   * 又窄又空；缩放到画布高度又会裁掉底部。这里先按自然尺寸截图（2x 便于高分屏），
   * 再以等高卡片的形式与文案排版合成。
   */
  async function shotPopup(extId, file, copy) {
    const p = await context.newPage();
    await p.setViewportSize({ width: 320, height: 1200 });
    await p.goto("chrome-extension://" + extId + "/popup.html");
    await p.waitForTimeout(700);
    // 宣传图只展示设置区：隐藏生词本、页脚与三项次要开关，
    // 让卡片高度可控（1:1 像素、不缩放），文字清晰不虚
    await p.evaluate(() => {
      ["tts", "ball", "delay"].forEach(id => {
        const el = document.getElementById(id);
        const row = el && el.closest ? el.closest(".row") : null;
        if (row) row.style.display = "none";
      });
      document.querySelectorAll(".words-panel, .ft, .ft-links, .ft-license, #siteList, .sites")
        .forEach(el => { el.style.display = "none"; });
      // popup 作为标签页打开时读不到当前站点域名，这一行会显示「无法获取域名」，
      // 放进商店截图容易被误读成报错，隐藏掉
      const disBtn = document.getElementById("disableSiteBtn");
      const disRow = disBtn && disBtn.closest ? disBtn.closest(".row") : null;
      if (disRow) disRow.style.display = "none";
    });
    const natW = await p.evaluate(() => document.body.getBoundingClientRect().width);
    const natH = await p.evaluate(() => document.body.scrollHeight);
    const shot = await p.screenshot({ fullPage: true, scale: "css" });
    const dataUrl = "data:image/png;base64," + shot.toString("base64");
    await p.close();

    // 1:1 展示，超出画布高度时居中并允许轻微裁切底部空白
    const cardH = Math.min(natH, H - 90);
    const cardW = Math.round(natW);
    const cardTop = Math.round((H - cardH) / 2);
    const comp = await context.newPage();
    await comp.setViewportSize({ width: W, height: H });
    await comp.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden;
        background:radial-gradient(1000px 620px at 18% 6%, #e9f0ff 0%, #f6f9fd 55%, #ffffff 100%);
        font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#16233c}
      .left{position:absolute;left:104px;top:196px;width:520px}
      .kicker{font:600 13px/1 sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#4a8cff;margin-bottom:20px}
      h2{font:700 52px/1.15 -apple-system,"Segoe UI",sans-serif;margin:0 0 26px;letter-spacing:-1px}
      ul{margin:0;padding:0;list-style:none}
      li{font:19px/1.9 -apple-system,"Segoe UI",sans-serif;color:#3d4a60;padding-left:28px;position:relative}
      li::before{content:"";position:absolute;left:0;top:11px;width:10px;height:10px;border-radius:50%;
        background:#4a8cff;box-shadow:0 0 0 4px rgba(74,140,255,.16)}
      .card{position:absolute;right:134px;top:${cardTop}px;height:${cardH}px;width:${cardW}px;border-radius:16px;overflow:hidden;
        box-shadow:0 30px 70px rgba(30,55,110,.20), 0 2px 0 rgba(0,0,0,.03);background:#fff}
      .card img{width:${cardW}px;display:block}
    </style></head><body>
      <div class="left">
        <div class="kicker">XuanYi · Hover Dictionary</div>
        <h2>${copy.title}</h2>
        <ul>${copy.bullets.map(b => "<li>" + b + "</li>").join("")}</ul>
      </div>
      <div class="card"><img src="${dataUrl}"></div>
    </body></html>`);
    await comp.waitForTimeout(200);
    await comp.screenshot({ path: path.join(OUT, file) });
    await comp.close();
  }

  console.log("完成：5 张截图 → " + OUT);
  await context.close();
  s.close();
})().catch(e => {
  console.error("生成失败: " + (e && e.stack || e));
  process.exit(1);
});
