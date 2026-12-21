/**
 * 访客统计保留期校验。
 *
 * 隐私政策承诺「统计日志保留 180 天，到期自动清理」，这里把承诺锁进测试：
 * 过期记录必须被过滤、边界日期必须保留、政策文案与代码常量必须一致。
 *
 * 运行：node test-retention.js
 */
const fs = require("fs");
const path = require("path");
const store = require("./Web/server/store.js");

const DIR = __dirname;
let pass = 0, fail = 0;
const t = (n, c, x) => { if (c) { pass++; console.log("  ✓ " + n); } else { fail++; console.log("  ✗ " + n + (x ? " → " + x : "")); } };

console.log("=".repeat(58));
console.log("访客统计保留期校验");
console.log("=".repeat(58));

const DAY = 86400000;
const NOW = 1900000000000; // 固定时间戳，结果可复现
const rec = days => ({ ts: NOW - days * DAY, ip: "1.1.1.1" });

// --- 1. 常量 ---
console.log("\n[常量]");
t("RETENTION_DAYS = 180", store.RETENTION_DAYS === 180, String(store.RETENTION_DAYS));
t("pruneRecords 已导出", typeof store.pruneRecords === "function");

// --- 2. 过滤行为 ---
console.log("\n[过滤]");
const list = [rec(400), rec(181), rec(180), rec(179), rec(1), rec(0)];

const kept = store.pruneRecords(list, NOW);
t("400 天前的记录被清理", kept.every(r => r.ts !== rec(400).ts));
t("181 天前的记录被清理", kept.every(r => r.ts !== rec(181).ts));
t("恰好 180 天的记录保留（边界含等于）", kept.some(r => r.ts === rec(180).ts));
t("179 天内的记录保留", kept.some(r => r.ts === rec(179).ts) && kept.some(r => r.ts === rec(1).ts));
t("保留数量为 4（边界 + 179 + 1 + 今天）", kept.length === 4, "kept=" + kept.length);
t("结果按时间原序返回", kept.map(r => r.ts).join() === [rec(180), rec(179), rec(1), rec(0)].map(r => r.ts).join());

// --- 3. 异常输入 ---
console.log("\n[异常]");
t("空数组返回空数组", store.pruneRecords([], NOW).length === 0);
t("null 不抛错", store.pruneRecords(null, NOW).length === 0);
t("缺少 ts 的脏记录被丢弃", store.pruneRecords([{ ip: "x" }], NOW).length === 0);
t("ts 非数字的脏记录被丢弃", store.pruneRecords([{ ts: "abc", ip: "x" }], NOW).length === 0);

// --- 4. 与隐私政策一致 ---
console.log("\n[文案一致性]");
const privacy = fs.readFileSync(path.join(DIR, "Web/privacy.html"), "utf8");
t("隐私政策写明 180 天", /保留\s*180\s*天/.test(privacy));
t("隐私政策不再声称「未设置自动过期」", !/未设置自动过期/.test(privacy));
t("英文版写明 180 days", /180 days/.test(privacy));

// --- 5. 清理时机 ---
console.log("\n[时机]");
const src = fs.readFileSync(path.join(DIR, "Web/server/store.js"), "utf8");
t("启动加载时清理一次", /records\.sort[\s\S]{0,120}pruneOld\(\)/.test(src));
t("写入路径上有每日清理（长跑进程也不会累积）",
  /function add\(rec\)[\s\S]{0,600}pruneOld\(\)/.test(src));
t("清理时重写文件而非只改内存", /renameSync\(tmp, VISITS_FILE\)/.test(src));

console.log("\n  通过 " + pass + " / " + (pass + fail));
process.exit(fail ? 1 : 0);
