#!/usr/bin/env node
"use strict";

// 从 CHANGELOG 提取当前版本条目，拼成 Release 说明。
// 需要先运行 build-package.js 生成 dist/package-meta.json。

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const CHANGELOG_PATH = path.join(ROOT, "CHANGELOG.md");
const META_PATH = path.join(ROOT, "dist", "package-meta.json");
const OUT_PATH = path.join(ROOT, "dist", "release-notes.md");

function extractSection(markdown, version) {
  const lines = markdown.split(/\r?\n/);
  const heading = new RegExp(
    "^##\\s+" + version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:\\s|$)"
  );
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (heading.test(lines[i])) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}

function formatBytes(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// Release 面向使用者，不展示「内部」这类仓库维护条目。
function dropInternal(text) {
  const parts = text.split(/^## /m);
  const head = parts.shift();
  const kept = parts
    .filter((section) => !section.startsWith("内部"))
    .map((section) => "## " + section);
  return (head + kept.join("")).trim();
}

function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const version = manifest.version;

  if (!fs.existsSync(META_PATH)) {
    throw new Error("缺少 dist/package-meta.json，请先运行 node tools/build-package.js");
  }
  const meta = JSON.parse(fs.readFileSync(META_PATH, "utf8"));

  const body = extractSection(fs.readFileSync(CHANGELOG_PATH, "utf8"), version);
  if (!body) {
    throw new Error(`CHANGELOG.md 中找不到 ${version} 的条目`);
  }

  const notes = [
    `# 航班价格记录簿 ${version}`,
    "",
    dropInternal(body.replace(/^### /gm, "## ")),
    "",
    "## 安装包",
    "",
    `\`${path.basename(meta.path)}\`（${formatBytes(meta.bytes)} 字节，${meta.fileCount} 个文件）`,
    "",
  ].join("\n");

  fs.writeFileSync(OUT_PATH, notes);
  console.log(`已生成 ${path.relative(ROOT, OUT_PATH)}`);
}

main();
