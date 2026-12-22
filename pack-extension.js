/**
 * 打包扩展上架 zip（只含运行时文件，不含测试/文档/构建脚本）。
 *
 * 为什么需要脚本：商店上传包一旦混入 test-*.js、demo-shots/ 或构建脚本，
 * 不仅体积变大，还会被审核质疑「扩展包含无关代码」。手工挑文件容易漏，
 * 这里用白名单 + 存在性校验，版本号直接取自 manifest。
 *
 * 输出：dist/hover-translate-<version>.zip（dist/ 已在 .gitignore 中）
 * 运行：node pack-extension.js
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const DIR = __dirname;
const manifest = JSON.parse(fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"));
const version = manifest.version;

// 运行时文件白名单：新增运行时文件时同步这里，test-manifest.js 会校验
const FILES = [
  "manifest.json",
  "background.js",
  "content.js",
  "content.css",
  "popup.html",
  "popup.js",
  "dict-pairs.js",
  "dict-lookup.js",
  "dict.js",
  "dict-extra.js",
  "dict-phrase.js",
  "dict-en-en.json"
];
const DIRS = ["icons", "_locales"];

const missing = FILES.filter(f => !fs.existsSync(path.join(DIR, f)));
if (missing.length) {
  console.error("缺少运行时文件：" + missing.join(", "));
  process.exit(1);
}
DIRS.forEach(d => {
  if (!fs.existsSync(path.join(DIR, d))) {
    console.error("缺少目录：" + d);
    process.exit(1);
  }
});

const outDir = path.join(DIR, "dist");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `hover-translate-${version}.zip`);

const targets = FILES.concat(DIRS).map(f => path.join(DIR, f));
execFileSync("powershell.exe", [
  "-NoProfile", "-NonInteractive", "-Command",
  "Compress-Archive -Path " + targets.map(t => "'" + t.replace(/'/g, "''") + "'").join(",") +
  " -DestinationPath '" + outFile.replace(/'/g, "''") + "' -Force"
], { stdio: "inherit" });

const size = fs.statSync(outFile).size;
console.log("已打包 " + path.relative(DIR, outFile) + "（" + (size / 1048576).toFixed(2) + " MB）");
console.log("包含：" + FILES.length + " 个文件 + " + DIRS.join(" / ") + " 目录");
