/**
 * 商店合规材料校验。
 *
 * Chrome Web Store 要求：隐私政策可达、数据收集有披露、第三方许可有署名。
 * 这些材料一旦被误删或漏改，审核会直接打回，所以用测试锁住。
 *
 * 运行：node test-compliance.js
 */
const fs = require("fs");
const path = require("path");

const DIR = __dirname;
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log("  ✓ " + n); } else { fail++; console.log("  ✗ " + n + (x ? " → " + x : "")); } };
const read = p => { try { return fs.readFileSync(path.join(DIR, p), "utf8"); } catch (_) { return ""; } };

console.log("=".repeat(58));
console.log("商店合规材料校验");
console.log("=".repeat(58));

// --- 1. 隐私政策 ---
console.log("\n[隐私政策]");
const privacy = read("Web/privacy.html");
t("Web/privacy.html 存在", privacy.length > 0);
t("说明在线兜底会把查询文本发给第三方", /在线兜底/.test(privacy) && /第三方翻译服务/.test(privacy));
t("说明可关闭在线兜底并完全离线", /关闭.{0,12}在线兜底|关闭「在线兜底翻译」/.test(privacy));
t("披露官网统计采集 IP 与归属地", /IP 地址/.test(privacy) && /归属地/.test(privacy));
t("声明无 Cookie / 无第三方统计脚本", /无 Cookie/.test(privacy));
t("覆盖 GDPR / CCPA 权利", /GDPR/.test(privacy) && /CCPA/.test(privacy));
t("提供可联系的邮箱", /383352644@qq\.com/.test(privacy));
t("包含英文版本", /lang="en"/.test(privacy));

// --- 2. 使用条款 ---
console.log("\n[使用条款]");
const terms = read("Web/terms.html");
t("Web/terms.html 存在", terms.length > 0);
t("说明词典数据来源与 MIT 许可", /ECDICT/.test(terms) && /MIT/.test(terms));
t("说明第三方翻译服务不保证可用", /第三方/.test(terms));
t("包含英文版本", /lang="en"/.test(terms));

// --- 3. 第三方署名 ---
console.log("\n[第三方署名]");
const notices = read("THIRD-PARTY-NOTICES.md");
t("THIRD-PARTY-NOTICES.md 存在", notices.length > 0);
t("包含 ECDICT 来源链接", /github\.com\/skywind3000\/ECDICT/.test(notices));
t("包含 MIT 许可全文", /Permission is hereby granted, free of charge/.test(notices));
t("保留原始版权行", /Copyright \(c\) 2025 Linwei/.test(notices));

// --- 4. 入口可达性 ---
console.log("\n[入口]");
const index = read("Web/index.html");
t("官网页脚可进入隐私政策", /href="\/privacy\.html"/.test(index));
t("官网页脚可进入使用条款", /href="\/terms\.html"/.test(index));
const popupJs = read("popup.js");
t("扩展面板提供隐私政策入口", /privacy\.html/.test(popupJs));
t("扩展面板提供使用条款入口", /terms\.html/.test(popupJs));
t("扩展面板展示词典许可", /ECDICT/.test(popupJs));
t("隐私政策页可回链使用条款", /href="\/terms\.html"/.test(privacy));

// --- 5. 商店提交材料 ---
console.log("\n[商店材料]");
const submit = read("STORE-SUBMISSION.md");
t("STORE-SUBMISSION.md 存在", submit.length > 0);
t("包含单一用途说明", /单一用途|Single purpose/.test(submit));
t("包含权限理由", /权限理由|Permission justification/.test(submit));
t("包含隐私政策 URL", /translate\.hnyingyou\.cn\/privacy\.html/.test(submit));
t("数据使用表单声明了 Website content", /Website content/.test(submit));

// --- 6. 扩展页面不加载远程代码（MV3 要求）---
console.log("\n[远程代码]");
const popupHtml = read("popup.html");
t("popup.html 未引入远程脚本", !/<script[^>]+src="https?:/i.test(popupHtml));
t("content.js 未使用 eval", !/\beval\s*\(/.test(read("content.js")));

console.log("\n  通过 " + pass + " / " + (pass + fail));
process.exit(fail ? 1 : 0);
