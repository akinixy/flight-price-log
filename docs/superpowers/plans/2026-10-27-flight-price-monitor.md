# 携程航班价格趋势记录扩展 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在用户浏览携程单程航班列表页时自动记录「航线 + 日期 + 舱位」的最低价历史，并在扩展弹窗中展示趋势和最近航班明细。

**Architecture:** Manifest V3 扩展。内容脚本在列表 DOM 连续稳定 2 秒后解析页面，把快照发给 service worker；service worker 按 30 分钟节流合并进 `chrome.storage.local`；弹窗读取存储，用原生 SVG 渲染列表、迷你趋势图和明细。全部为原生 JS，无构建步骤、无运行时依赖。

**Tech Stack:** Chrome / Edge Manifest V3、原生 HTML/CSS/JS、Node 24 内置测试运行器、Edge headless 做浏览器内测试。

**Spec:** [`../specs/2026-10-27-flight-price-monitor-design.md`](../specs/2026-10-27-flight-price-monitor-design.md)

## 实施后的路径变更（2026-10-28）

本计划下方步骤中的 `test/parser-test.html`、`test/autoscroll-test.html`、`test/chart-test.html`、`test/popup-test.html`、`test/fixtures.js` 已迁移到仓库根目录：

- `test-parser.html`、`test-autoscroll.html`、`test-chart.html`、`test-popup.html`
- `test-fixtures.js`（由 `tools/build-fixtures.js` 生成）
- Node 单元测试仍在 `test/merge.test.js`、`test/format.test.js`

迁移原因：测试页需要引用 `../src/...` 时，某些预览环境会限制访问打开文件所在目录之外的文件；移到根目录后引用统一为向下的 `src/...`。

## Global Constraints

- 仅 Chrome / Edge，Manifest V3；原生 JS/HTML/CSS；不引入框架、构建工具或第三方运行时依赖。
- 扩展只申请 `storage` 权限；内容脚本只匹配 `https://flights.ctrip.com/online/list/*`。
- 界面文案使用简体中文。
- 所有数据只写入 `chrome.storage.local`，扩展不发起任何网络请求。
- v1 只处理中国大陆国内单程（`flightWay === "S"`，出发/到达国家 ID 均为 1）；国际、港澳台、往返、多程跳过。
- URL 是日期和航线代码的唯一事实来源；内联 `GlobalSearchCriteria` 只有在日期和城市代码都与 URL 一致时，才提供中文名、国家 ID 和 flightWay。
- 存储键：`oneway:ORIGIN-DEST:YYYY-MM-DD:cabin`；舱位取自 URL 的 `cabin`，统一小写，缺失为 `unknown`。
- 合并规则：同一航线 30 分钟内只保留一个历史点；航线总数最多 100 条，超出淘汰最久未更新；历史最多 1000 点；完整航班明细最多 200 条，只保留在 `latest`。
- 不弹通知、不后台定时查询、不自动打开页面。
- 不自动执行 `git commit`；如果用户要求提交，使用 `commit-commands:commit`，一次只提交当前任务相关文件。
- 本机 Edge 路径：`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`；浏览器测试统一通过 `node tools/run-browser-test.js <html>` 运行。
- 测试夹具由 `tools/build-fixtures.js` 从用户保存的真实页面 `E:\Downloads\宜昌到长春机票查询预订-宜昌飞长春特价机票价格-携程飞机票.html` 生成；完整页面不提交，只提交裁剪后的 `test/fixtures.js`。

## Review Focus

1. 价格文本包含千分位、货币符号或「起」字时，应解析出正确整数（`¥1,520 起` → `1520`）。测试在 Task 4。
2. 中转航班有多个航班号且到达跨天时，应得到 `FM9366/FM9071` 和 `10:35+1`。测试在 Task 4。
3. 页内切换日期后，内联脚本可能仍是旧日期；记录必须使用 URL 的日期。测试在 Task 3。
4. 重复访问或分批加载时，不能产生重复历史点，也不能永久保留不完整的最低价。测试在 Task 4（`shouldUpdate`）和 Task 5（30 分钟节流）。
5. 国际或非单程页面不能被写入国内单程的存储键。测试在 Task 3。

---

### Task 1: 可加载的扩展骨架

**Files:**
- Create: `manifest.json`, `src/background.js`, `src/popup/popup.html`, `src/popup/popup.css`, `src/popup/popup.js`, `.gitignore`

**Interfaces:**
- Produces: 可被 Edge「加载解压缩的扩展」直接加载的 MV3 扩展；`storage` 权限；action 弹窗路径 `src/popup/popup.html`。

- [ ] **Step 1: 写 `manifest.json`**（先不加 content_scripts 和 icons，对应文件还不存在）：

```json
{
  "manifest_version": 3,
  "name": "携程航班价格记录",
  "version": "0.1.0",
  "description": "浏览携程航班列表时自动记录航线价格，弹窗查看历史趋势。数据仅保存在本机。",
  "permissions": ["storage"],
  "background": { "service_worker": "src/background.js" },
  "action": {
    "default_popup": "src/popup/popup.html",
    "default_title": "航班价格趋势"
  }
}
```

- [ ] **Step 2: 写 `src/background.js`**：只包含 `"use strict";`。
- [ ] **Step 3: 写弹窗外壳**：`popup.html` 包含 `<div id="app"></div>`，依次加载 `popup.css`、`popup.js`；`popup.js` 暂时执行 `document.getElementById("app").textContent = "暂无记录";`；`popup.css` 设置 `body { width: 380px; margin: 0; font-family: system-ui, "Microsoft YaHei", sans-serif; }`。
- [ ] **Step 4: 写 `.gitignore`**：`node_modules/`、`test/.preview-*.png`、`Thumbs.db`、`.DS_Store`。
- [ ] **Step 5: 验证 manifest 与引用文件**：

```bash
node -e "const fs=require('fs');const m=JSON.parse(fs.readFileSync('manifest.json','utf8'));if(m.manifest_version!==3)throw new Error('not mv3');for(const p of [m.action.default_popup,m.background.service_worker])if(!fs.existsSync(p))throw new Error('missing '+p);console.log('manifest ok')"
```

预期输出：`manifest ok`。

- [ ] **Step 6: 语法检查**：

```bash
node --check src/background.js && node --check src/popup/popup.js
```

预期：无输出、退出码 0。

- [ ] **Step 7: 手动检查**（记录结果，不提交）：Edge 打开 `edge://extensions`，开启开发者模式，加载解压缩的扩展，选择 `D:\ClaudeCode\airticket`；点击工具栏图标，弹窗显示「暂无记录」。

### Task 2: 真实页面夹具 + URL 解析 + 浏览器测试运行器

**Files:**
- Create: `tools/build-fixtures.js`, `test/fixtures.js`（生成）, `test/parser-test.html`, `tools/run-browser-test.js`, `src/content/parser.js`

**Interfaces:**
- Produces:
  - `CtripParser.parseUrl(url: string): { flightWay: "oneway", originCode, destCode, departDate, cabin, canonicalUrl } | null`
  - `node tools/run-browser-test.js <html-path>`：用 Edge headless 打开页面，页面在 `#result[data-result]` 写入 `pass|fail`，运行器据此退出 0/1。
  - `test/fixtures.js` 暴露 `globalThis.CTRIP_FIXTURES = { domesticHtml, searchCriteriaScript, staleScript, internationalScript }`。

- [ ] **Step 1: 写 `tools/build-fixtures.js`**：
  - 从命令行参数读取源文件，缺省为 `E:\Downloads\宜昌到长春机票查询预订-宜昌飞长春特价机票价格-携程飞机票.html`。
  - 截取 `window['GlobalSearchCriteria'] = ` 到其所在 `</script>` 之间的原始脚本文本。
  - 找到所有 `class="flight-item domestic"` 的位置，切出每张完整卡片（到下一个卡片开始之前），保留同时包含 `flight-price` 和 `plane-No` 的前 2 张。
  - 用真实页头的 `.address .depart` / `.arrive` 文本构造最小头部；把 2 张卡片包进 `<div class="flight-list root-flights">`。
  - 基于同一份 `GlobalSearchCriteria` JSON 克隆出 `staleScript`（`departureDate` 改为 `2026-11-01`）和 `internationalScript`（`arrivalCountryId` 改为 `2`），分别重新拼成 `window['GlobalSearchCriteria'] = {...};` 文本。
  - 用 `JSON.stringify` 把 `domesticHtml`、`searchCriteriaScript`、`staleScript`、`internationalScript` 写入 `test/fixtures.js`，内容形如 `globalThis.CTRIP_FIXTURES = {...};`。
  - 源文件不存在或找不到标记时，打印明确错误并退出 1。

- [ ] **Step 2: 生成并检查夹具**：

```bash
node tools/build-fixtures.js
node -e "const fs=require('fs');const s=fs.readFileSync('test/fixtures.js','utf8');if(!s.includes('flight-item domestic'))throw new Error('no card');if(!s.includes('GlobalSearchCriteria'))throw new Error('no script');console.log('fixtures ok')"
```

预期：`fixtures ok`。

- [ ] **Step 3: 写 `tools/run-browser-test.js`**：
  - 按顺序查找 `process.env.EDGE_PATH`、`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`、`C:\Program Files\Microsoft\Edge\Application\msedge.exe`、Chrome 的两个标准路径。
  - 用 `fs.mkdtempSync` 建临时 user-data-dir，`execFileSync` 运行：
    `--headless=new --disable-gpu --no-first-run --user-data-dir=<tmp> --virtual-time-budget=3000 --dump-dom file:///<test-file>`。
  - stdout 必须包含 `data-result="pass"`；否则打印包含 `FAIL` 的片段并退出 1。
  - 找不到浏览器时打印提示并退出 2；结束时删除临时目录。

- [ ] **Step 4: 写 `test/parser-test.html`**：加载 `fixtures.js` 和 `../src/content/parser.js`；断言函数把结果写入 `<div id="result" data-result="pass|fail">PASS: n / FAIL: ...</div>`。先只写 `parseUrl` 断言：

```js
const url = "https://flights.ctrip.com/online/list/oneway-yih-cgq?depdate=2026-11-12&cabin=y_s_c_f&adult=1&child=0&infant=0";
assertEqual("航线代码", CtripParser.parseUrl(url).originCode, "YIH");
assertEqual("日期", CtripParser.parseUrl(url).departDate, "2026-11-12");
assertEqual("舱位", CtripParser.parseUrl(url).cabin, "y_s_c_f");
assertEqual("规范链接", CtripParser.parseUrl(url).canonicalUrl,
  "https://flights.ctrip.com/online/list/oneway-yih-cgq?depdate=2026-11-12&cabin=y_s_c_f&adult=1&child=0&infant=0");
assertEqual("非列表页", CtripParser.parseUrl("https://flights.ctrip.com/"), null);
assertEqual("缺省舱位", CtripParser.parseUrl("https://flights.ctrip.com/online/list/oneway-yih-cgq?depdate=2026-11-12").cabin, "unknown");
```

- [ ] **Step 5: 运行测试确认失败**：

```bash
node tools/run-browser-test.js test/parser-test.html
```

预期：退出码 1，输出包含 `FAIL`（`CtripParser` 未定义）。

- [ ] **Step 6: 在 `src/content/parser.js` 实现 `parseUrl`**：
  - 用 `new URL`；路径正则 `^/online/list/oneway-([a-z]{3})-([a-z]{3})$`（忽略大小写），代码统一转大写，规范链接里转小写。
  - `depdate` 必须是 `YYYY-MM-DD`；`cabin` 取 query 并转小写，缺失为 `unknown`。
  - `adult/child/infant` 取 query，缺省 `1/0/0`。
  - `canonicalUrl` 固定顺序拼成 `https://flights.ctrip.com/online/list/oneway-<o>-<d>?depdate=...&cabin=...&adult=...&child=...&infant=...`，丢弃其他 query 参数。
  - 不匹配时返回 `null`。
  - 文件用 UMD 形式同时设置浏览器全局 `CtripParser` 和 `module.exports`。

- [ ] **Step 7: 再运行测试**：

```bash
node tools/run-browser-test.js test/parser-test.html
```

预期：退出码 0，输出包含 `PASS:`。

### Task 3: 页面上下文解析（陈旧脚本、国际页、兜底）

**Files:**
- Modify: `src/content/parser.js`
- Test: `test/parser-test.html`

**Interfaces:**
- Consumes: `CtripParser.parseUrl`、`CTRIP_FIXTURES.*`。
- Produces:
  - `CtripParser.parseSearchCriteria(scriptTexts: string[]): { flightWay, originCode, destCode, originName, destName, departDate, departureCountryId, arrivalCountryId } | null`
  - `CtripParser.buildPageContext({ url, scriptTexts, doc }): { ok: true, context: PageContext } | { ok: false, reason: "unsupported-url" | "not-oneway" | "not-domestic" }`
  - `PageContext = { flightWay: "oneway", originCode, originName, destCode, destName, departDate, cabin, currency: "CNY", url }`

- [ ] **Step 1: 在 `test/parser-test.html` 加入断言**（用 `new DOMParser().parseFromString(CTRIP_FIXTURES.domesticHtml, "text/html")`）：
  - 真实脚本 + URL → `ok`；`originName === "宜昌"`、`destName === "长春"`、`currency === "CNY"`、`cabin === "y_s_c_f"`。
  - `staleScript` + 同一个 URL → `ok`；`departDate === "2026-11-12"`（URL 优先）；中文名来自 DOM 的 `.address .depart/.arrive`。
  - `internationalScript` → `{ ok: false, reason: "not-domestic" }`。
  - 在测试里克隆 `searchCriteriaScript` 的 JSON，把 `flightWay` 改为 `"R"` 后重新拼成脚本文本 → `{ ok: false, reason: "not-oneway" }`。
  - `scriptTexts: []` → `ok`，城市名来自 DOM 或代码大写。
  - 非 oneway URL → `{ ok: false, reason: "unsupported-url" }`。

- [ ] **Step 2: 运行测试确认失败**：

```bash
node tools/run-browser-test.js test/parser-test.html
```

预期：退出码 1，`FAIL` 提到 `buildPageContext` 未定义或断言不符。

- [ ] **Step 3: 实现 `parseSearchCriteria`**：遍历 `scriptTexts`，找到包含 `GlobalSearchCriteria` 的文本；从标记后第一个 `{` 开始做括号配对（跳过 JSON 字符串里的花括号和转义字符），截取完整 JSON 后 `JSON.parse`；读取 `flightWay` 和 `flightSegments[0]`；代码统一转大写；任何必要字段缺失时返回 `null`。

- [ ] **Step 4: 实现 `buildPageContext`**：
  1. `parseUrl` 失败 → `{ ok: false, reason: "unsupported-url" }`。
  2. `parseSearchCriteria` 得到 `criteria`；仅当 `criteria.departDate === urlInfo.departDate && criteria.originCode === urlInfo.originCode && criteria.destCode === urlInfo.destCode` 时视为一致。
  3. 一致时：若 `flightWay !== "S"` → `not-oneway`；若任一国家 ID 存在且 `Number(id) !== 1` → `not-domestic`；中文名采用脚本值。
  4. 不一致或没有脚本时：中文名取 `doc.querySelector(".address .depart")` / `.arrive` 的 `textContent`，再兜底城市代码大写；不做国家/单程判断（URL 已经是 oneway）。
  5. 返回 `context`，其中 `url` 使用 `urlInfo.canonicalUrl`。

- [ ] **Step 5: 运行测试确认通过**：

```bash
node tools/run-browser-test.js test/parser-test.html
```

预期：`PASS:`，退出码 0。

### Task 4: 航班解析与快照比较

**Files:**
- Modify: `src/content/parser.js`
- Test: `test/parser-test.html`

**Interfaces:**
- Consumes: `buildPageContext`。
- Produces:
  - `CtripParser.parseFlights(doc: Document): Flight[]`
  - `Flight = { no: string, airline: string, departTime: "20:25", arriveTime: "10:35+1" | "10:35", transfers: number, price: number }`
  - `CtripParser.extractSnapshot({ doc, url, scriptTexts }): { ok: true, snapshot: Snapshot } | { ok: false, reason: string }`
  - `Snapshot = PageContext & { t: number, minPrice: number, minFlightNo: string, flights: Flight[] }`
  - `CtripParser.isSameSnapshot(a: Snapshot, b: Snapshot): boolean`
  - `CtripParser.shouldUpdate(prev: Snapshot | null, next: Snapshot): boolean`（`prev` 为空返回 `true`；否则 `next.minPrice < prev.minPrice || next.flights.length > prev.flights.length`）

- [ ] **Step 1: 在测试页加入航班断言**：
  - `parseFlights(domesticDoc)` 长度为 2。
  - 第一张卡：`no === "FM9366/FM9071"`、`airline === "上海航空"`、`departTime === "20:25"`、`arriveTime === "10:35+1"`、`transfers === 1`、`price === 520`。
  - 在单独的 Document 里追加一张合成直飞卡（价格文本 `¥1,520 起`、航班号 `CA1234`、到达无跨天）：`price === 1520`、`no === "CA1234"`、`transfers === 0`、`arriveTime === "10:30"`。
  - 在单独的 Document 里追加一张价格为 `¥--` 的卡：被跳过，结果不包含它。
  - 在单独的 Document 里放同一张卡两次：只保留一条。
  - 在单独的 Document 里放 65 张价格递增的合成卡：结果长度为 60，保留最便宜的 60 张。
  - `extractSnapshot({ doc: domesticDoc, url, scriptTexts: [raw] })` → `minPrice === 520`、`minFlightNo === "FM9366"`、`t` 是正整数。
  - `isSameSnapshot`：最低价、航班数量和航班标识都相同 → `true`；改最低价 → `false`。
  - `shouldUpdate`：`null` → `true`；价格下降 → `true`；航班数增加 → `true`；价格上升且数量不变 → `false`。

- [ ] **Step 2: 运行测试确认失败**：

```bash
node tools/run-browser-test.js test/parser-test.html
```

预期：`FAIL`，`parseFlights` 未定义或断言不符。

- [ ] **Step 3: 实现 `parseFlights`**：
  - 把 `.flight-list.root-flights`、`.flight-item`、`.flight-price .price`、`.plane-No`、`.airline-name`、`.depart-box .time`、`.arrive-box .time`、`.arrow-transfer span` 写成文件顶部的 `SELECTORS` 常量，解析函数统一引用。
  - 根节点 `SELECTORS.list`，找不到时退回 `doc`；遍历 `SELECTORS.item`。
  - 价格：`.flight-price .price` 的 `textContent`，删除所有非数字字符后转整数；空、0 或非数字跳过。
  - 航班号：`.plane-No` 每个取第一个空白分段，保留 `^[A-Z0-9]{2}\d{3,4}$`（忽略大小写），去重后 `/` 连接；没有有效航班号跳过。
  - 航空公司：每个 `.airline-name` 的直接文本节点拼接、去重、`/` 连接。
  - 时间：`.depart-box .time`、`.arrive-box .time` 中第一个 `\d{1,2}:\d{2}`；到达时间若同元素内出现 `+N天`，追加 `+N`。
  - 中转：`.arrow-transfer span` 匹配 `转\s*(\d+)\s*次`，否则 0。
  - 按 `no|departTime` 去重；按价格升序、起飞时间升序；最多 200 条。

- [ ] **Step 4: 实现 `extractSnapshot`、`isSameSnapshot`、`shouldUpdate`**：
  - `extractSnapshot` 先 `buildPageContext`，失败原样返回；`parseFlights` 为空返回 `{ ok: false, reason: "no-flights" }`；最低价取排序后的第一项；`minFlightNo` 取该项 `no` 的第一段；`t = Date.now()`。
  - `isSameSnapshot` 比较 `minPrice`、`flights.length` 和排序后的 `no|departTime|price` 列表。
  - `shouldUpdate` 按 Interfaces 中的定义实现。

- [ ] **Step 5: 运行测试确认通过**：

```bash
node tools/run-browser-test.js test/parser-test.html
```

预期：`PASS:`，退出码 0。

### Task 5: 存储合并逻辑（Node 测试）

**Files:**
- Create: `src/shared/merge.js`, `test/merge.test.js`

**Interfaces:**
- Produces:
  - `CtripStore.THROTTLE_MS = 1800000`
  - `CtripStore.MAX_HISTORY = 1000`
  - `CtripStore.validateSnapshot(snapshot): { ok: true } | { ok: false, error: string }`
  - `CtripStore.mergeSnapshot(routes, snapshot, now = Date.now()): { ok: true, routes, result: "created" | "updated" | "appended" } | { ok: false, error }`
  - 存储条目字段与设计文档 §7 一致。

- [ ] **Step 1: 写 `test/merge.test.js`**（`node:test` + `node:assert/strict`），用 `makeSnapshot(overrides)` 生成合法快照，覆盖：
  - `validateSnapshot` 接受合法快照；拒绝空对象、日期格式错误、`price: 0`、`flights: []`、`flights.length > 60`、`minPrice` 与航班最低价不一致。
  - `mergeSnapshot({}, snap, t0)` → `result === "created"`，键为 `oneway:YIH-CGQ:2026-11-12:y_s_c_f`，`history.length === 1`，`createdAt === t0`。
  - 同一键在 `t0 + 10 分钟` 合并 → `result === "updated"`，`history.length === 1`，历史点和 `latest` 都变成新价格。
  - 在 `t0 + 31 分钟` 合并 → `result === "appended"`，`history.length === 2`。
  - 不同 `cabin` → 生成另一个键，互不影响。
  - 预置 1000 个历史点后追加 → 仍为 1000，最旧的点被丢弃。
  - `createdAt` 在更新时保持不变，`updatedAt` 更新为 `now`。

- [ ] **Step 2: 运行测试确认失败**：

```bash
node --test test/merge.test.js
```

预期：FAIL，`Cannot find module '../src/shared/merge.js'`。

- [ ] **Step 3: 实现 `src/shared/merge.js`**（UMD，同时设置 `globalThis.CtripStore` 和 `module.exports`）：
  - `validateSnapshot` 按设计文档字段逐项校验：`flightWay === "oneway"`、三字码大写、`departDate` 格式、`cabin` 小写、`currency === "CNY"`、`url` 以 `https://flights.ctrip.com/` 开头、`t`/`minPrice` 正整数、`flights` 1–200 条且每条字段合法、`minPrice === Math.min(...prices)`。
  - `mergeSnapshot` 先校验；键由 `oneway:ORIGIN-DEST:departDate:cabin` 生成；30 分钟窗口内替换最后一个历史点并更新 `latest`，否则追加；超过 1000 点从头部截断；保留 `createdAt`，更新 `updatedAt`；`latest = { t, minPrice, minFlightNo, flights }`。

- [ ] **Step 4: 运行测试确认通过**：

```bash
node --test test/merge.test.js
```

预期：全部测试 PASS。

### Task 6: 后台消息与存储

**Files:**
- Modify: `src/background.js`

**Interfaces:**
- Consumes: `CtripStore.mergeSnapshot`。
- Produces: `chrome.runtime.onMessage` 处理 `{ type: "RECORD_SNAPSHOT", payload: Snapshot }`，返回 `{ ok: true, result }` 或 `{ ok: false, error }`；存储键 `ctripRoutes`。

- [ ] **Step 1: 在 `src/background.js` 顶部加** `importScripts("shared/merge.js");`（相对 `src/background.js` 解析为 `src/shared/merge.js`）。
- [ ] **Step 2: 实现串行队列**：模块级 `let queue = Promise.resolve();`；监听器只处理 `RECORD_SNAPSHOT`；如果 `sender.tab?.url` 存在且不以 `https://flights.ctrip.com/` 开头则忽略，`url` 缺失时接受（避免因权限差异误拒）。把任务接到队列尾部，并用 `queue = queue.then(run, run)` 保证一次失败不会卡死后续消息；`sendResponse` 返回结果，监听器返回 `true`。
- [ ] **Step 3: 实现 `record(snapshot)`**：`await chrome.storage.local.get("ctripRoutes")`；调用 `CtripStore.mergeSnapshot`；失败返回 `{ ok: false, error }`；成功写回 `{ ctripRoutes: merged.routes }` 并返回 `{ ok: true, result }`。
- [ ] **Step 4: 语法检查**：

```bash
node --check src/background.js
```

预期：无输出、退出码 0。

> 验证边界：后台依赖浏览器 API，本任务只做语法检查；合并正确性由 Task 5 覆盖，真实消息链路由 Task 12 手工验证。

### Task 7: 内容脚本触发

**Files:**
- Create: `src/content/ctrip.js`
- Modify: `manifest.json`

**Interfaces:**
- Consumes: `CtripParser.extractSnapshot`、`CtripParser.mergeSnapshots`、`CtripParser.isSameSnapshot`、`CtripAutoScroll.collect`。
- Produces: 页面停留期间持续观察，首批数据出现后自动滚动采集全部分批航班，累积合并后向后台发送 `RECORD_SNAPSHOT`；只有出现新航班或价格变化才发送。

- [ ] **Step 1: 实现 `src/content/autoscroll.js`**：UMD 模块，导出 `findScrollTarget(node)`、`scrollToBottom(target)`、`collect({target, count, settleMs, maxRounds, idleRounds, shouldStop, onRound})`。`collect` 反复滚到底部并派发 `scroll` 事件，连续 `idleRounds` 轮条目数和高度都不增长时停止，结束后恢复原滚动位置；被 `shouldStop()` 中断时返回 `stopped: "interrupted"`。
- [ ] **Step 2: 实现 `src/content/ctrip.js`**（IIFE，无全局导出）：
  - 常量：`DEBOUNCE_MS = 2000`、`URL_POLL_MS = 1000`。
  - 状态：`lastUrl`、`accumulated`（本次停留已见航班）、`lastSaved`（最近一次成功保存的快照）、`scriptTexts`（首次扫描包含 `GlobalSearchCriteria` 的 `<script>` 文本并缓存；URL 变化时清空缓存并在下一次 `evaluate` 重新扫描）、`observer`、`debounceTimer`、`urlTimer`。
  - `evaluate()`：调用 `CtripParser.extractSnapshot({ doc: document, url: location.href, scriptTexts })`；失败只记一次日志并等待下一次 DOM 变化，不停止观察；成功时用 `CtripParser.mergeSnapshots(accumulated, snapshot)` 合并，结果与 `accumulated` 相同则不处理，否则更新 `accumulated`；若与 `lastSaved` 不同才发送，后台返回 `{ok:true}` 后再更新 `lastSaved`，失败则保留以便下次重试。
  - `scheduleEvaluate()`：每次 DOM 变化重置 2 秒防抖定时器。
  - `send(snapshot)`：`chrome.runtime.sendMessage({ type: "RECORD_SNAPSHOT", payload: snapshot })`，返回结果 Promise；传输异常解析为 `null`。
  - `reset()`：URL 变化时清空 `accumulated`、`lastSaved`、`scriptTexts`，断开并重新开始观察。
  - 启动：`document_idle` 时若 `location.hostname === "flights.ctrip.com"` 且 `location.pathname.startsWith("/online/list/")`，监听 `document.documentElement` 的 `childList + subtree` 变化，并每 1 秒比较 `location.href`。
  - 不设采集结束时间：页面停留期间持续观察。
  - 首批数据保存成功后调用 `autoCollectAll()`：用 `CtripAutoScroll.collect` 按屏幕高度逐步下滚；等待由 MutationObserver（列表新增节点）和 ResizeObserver（高度变化）驱动，`stepTimeoutMs` 3000 只作兜底；每轮滚到底且连续 2 轮不增长时结束；本轮有新增则从顶部再滚一轮，最多 8 轮、总时长 90 秒，并尝试点击「查看更多/加载更多」按钮；滚动目标同时包括列表的可滚动祖先、内部包含航班卡片的滚动容器和文档滚动元素；`onBatch` 只调用 `mergeCurrent()` 合并到内存，结束后统一 `flush()` 一次；用户操作（wheel/touchstart/pointerdown/keydown）会中断采集；每次页面（或 URL 变化后）只主动采集一次。控制台打印 `[航班价格记录]` 开头的开始/批次/结束日志。
  - 任何跳过或解析失败只在控制台用 `[航班价格记录]` 前缀输出一次，不写入数据。
- [ ] **Step 2: 在 `manifest.json` 增加**：

```json
"content_scripts": [
  {
    "matches": ["https://flights.ctrip.com/online/list/*"],
    "js": ["src/content/parser.js", "src/content/autoscroll.js", "src/content/ctrip.js"],
    "run_at": "document_idle"
  }
]
```

- [ ] **Step 3: 语法与 manifest 检查**：

```bash
node --check src/content/ctrip.js && node -e "JSON.parse(require('fs').readFileSync('manifest.json','utf8'));console.log('manifest ok')"
```

预期：`manifest ok`，退出码 0。

### Task 8: 格式化工具（Node 测试）

**Files:**
- Create: `src/shared/format.js`, `test/format.test.js`

**Interfaces:**
- Produces:
  - `CtripFormat.formatPrice(n): string` → `¥520`
  - `CtripFormat.formatDateLabel(iso, now = new Date()): string` → `11月12日`；跨年时 `2026年11月12日`
  - `CtripFormat.formatTimestamp(epoch, now = new Date()): string` → `10月27日 14:30`
  - `CtripFormat.formatCabin(cabin): string` → 映射表
  - `CtripFormat.formatDelta(current, previous): string` → `+¥20` / `-¥20` / `持平`；`previous` 为 `null` 时返回空字符串

- [ ] **Step 1: 写 `test/format.test.js`**，断言：
  - `formatPrice(520) === "¥520"`。
  - `formatDateLabel("2026-11-12", new Date(2026, 9, 27)) === "11月12日"`；`formatDateLabel("2027-01-05", new Date(2026, 9, 27)) === "2027年1月5日"`。
  - `formatTimestamp(new Date(2026, 9, 27, 14, 30).getTime(), new Date(2026, 9, 27, 18, 0)) === "10月27日 14:30"`。
  - `formatCabin("y_s_c_f") === "全部舱位"`、`formatCabin("y") === "经济舱"`、`formatCabin("unknown") === "unknown"`。
  - `formatDelta(520, 500) === "+¥20"`、`formatDelta(480, 500) === "-¥20"`、`formatDelta(500, 500) === "持平"`、`formatDelta(520, null) === ""`。

- [ ] **Step 2: 运行测试确认失败**：

```bash
node --test test/format.test.js
```

预期：FAIL，模块不存在。

- [ ] **Step 3: 实现 `src/shared/format.js`**（UMD）：
  - 日期字符串用 `iso.split("-")` 构造本地 `Date`，不要用 `new Date(iso)`，避免时区偏移。
  - `formatTimestamp` 显示 `M月D日 HH:mm`；跨年时显示 `YYYY年M月D日 HH:mm`。
  - 舱位映射：`y_s_c_f → 全部舱位`、`y → 经济舱`、`s → 超级经济舱`、`c → 公务舱`、`f → 头等舱`，其他原样返回。

- [ ] **Step 4: 运行测试确认通过**：

```bash
node --test test/format.test.js
```

预期：全部 PASS。

### Task 9: 图表模块（浏览器测试）

**Files:**
- Create: `src/popup/chart.js`, `test/chart-test.html`

**Interfaces:**
- Consumes: `CtripFormat.formatDateLabel`。
- Produces:
  - `CtripChart.buildSparkline(points, width = 96, height = 28): SVGSVGElement`
  - `CtripChart.buildLineChart(points, width = 340, height = 160): SVGSVGElement`
  - `points = [{ t: number, minPrice: number }]`

- [ ] **Step 1: 写 `test/chart-test.html`**：加载 `../src/shared/format.js`、`../src/popup/chart.js`；对以下情况断言并写入 `#result[data-result]`：
  - 1 个点：`buildLineChart` 返回 `<svg>`，包含文本「仅 1 条记录」，不抛错。
  - 3 个点：包含 1 条 `<polyline>`、3 个 `<circle>`，`outerHTML` 不含 `NaN` 或 `Infinity`。
  - 3 个相同价格：仍包含 `<polyline>`，不出现 `NaN`。
  - 25 个点：`buildSparkline` 只使用最后 20 个点（`polyline` 的 `points` 属性有 20 组坐标）。
- [ ] **Step 2: 运行测试确认失败**：

```bash
node tools/run-browser-test.js test/chart-test.html
```

预期：FAIL，`CtripChart` 未定义。

- [ ] **Step 3: 实现 `src/popup/chart.js`**（UMD，全局 `CtripChart`）：
  - 所有 SVG 元素用 `document.createElementNS("http://www.w3.org/2000/svg", ...)` 创建，禁止用 `innerHTML` 拼接数据。
  - 折线图留出 `left=36, right=12, top=16, bottom=24` 边距；Y 轴按最低价上下留 10% 余量，价格全相同则居中画水平线；X 轴按时间线性映射，只有一个时间点时居中。
  - 最少标注最低价、最高价和首尾日期；`<title>` 写「最低价 ¥x，最高价 ¥y」。
  - Sparkline 取最后 20 个点，无标签、`aria-hidden="true"`；只有一个点时画水平短线。
  - 空数组返回不含折线的占位 SVG。

- [ ] **Step 4: 运行测试确认通过**：

```bash
node tools/run-browser-test.js test/chart-test.html
```

预期：`PASS:`，退出码 0。

- [ ] **Step 5: 截图目检**（记录结果，不提交）：

```bash
"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless=new --disable-gpu --no-first-run --window-size=800,900 --virtual-time-budget=3000 --screenshot="D:/ClaudeCode/airticket/test/.preview-chart.png" "file:///D:/ClaudeCode/airticket/test/chart-test.html"
```

确认折线、坐标标签没有重叠或空白。

### Task 10: 弹窗 UI（列表、趋势、明细、删除）

**Files:**
- Modify: `src/popup/popup.html`, `src/popup/popup.css`, `src/popup/popup.js`
- Create: `test/popup-test.html`

**Interfaces:**
- Consumes: `CtripFormat.*`、`CtripChart.*`、`chrome.storage.local` 的 `ctripRoutes`。
- Produces: 弹窗完整界面；`popup.js` 在初始化完成后把 `globalThis.__popupReady` 设为 Promise，供测试页等待。

- [ ] **Step 1: 写 `test/popup-test.html`**：
  - 定义 mock `chrome.storage.local`（`get`/`set` 返回 Promise，内存对象保存数据，`onChanged.addListener` 为空函数），预置两条航线：字段完全按设计文档 §7 的条目结构构造；第一条 `history` 有 3 个点（600 / 560 / 520），第二条只有 1 个点。
  - 按顺序加载 `../src/shared/format.js`、`../src/popup/chart.js`、`../src/popup/popup.js`。
  - 在 `window.__popupReady.then(...)` 中断言：
    - 按 `updatedAt` 倒序渲染 2 张卡片；标题包含「宜昌 → 长春」和「11月12日」；价格显示 `¥`；舱位标签为「全部舱位」。
    - 历史最低和「较上次」文案出现；每张卡片有 sparkline SVG。
    - 点击「展开」后出现折线图 SVG 和航班表；默认 10 行，点击「显示全部 N 条」后显示全部（测试夹具 12 条时断言 12 行），再次点击「收起」回到 10 行。
    - 点击删除按钮一次，文本变为「确认删除」；再次点击并等待一个 0ms 定时器后，卡片从 DOM 移除，mock 存储中的键也删除。
    - 点击「清空全部数据」两次（中间等待 0ms），显示空状态文案「打开携程航班列表页后，这里会自动出现价格记录」。
  - 断言结果写入 `#result[data-result]`。

- [ ] **Step 2: 运行测试确认失败**：

```bash
node tools/run-browser-test.js test/popup-test.html
```

预期：FAIL，`__popupReady` 未定义或断言不符。

- [ ] **Step 3: 实现 `popup.html`、`popup.css`、`popup.js`**：
  - `popup.html` 外壳：`<div id="app"></div>`，依次加载 `../shared/format.js`、`chart.js`、`popup.js`。
  - `popup.css`：380px 宽、卡片、按钮、空状态、可访问焦点样式。
  - `popup.js`：
    - `init()`：`const data = await chrome.storage.local.get("ctripRoutes"); const routes = data.ctripRoutes || {};` 渲染；`chrome.storage.onChanged.addListener` 在 `ctripRoutes` 变化时重新渲染。
    - `render(routes)`：清空 `#app`，按 `updatedAt` 倒序；每条卡片用 DOM API 构建，文本一律用 `textContent`。
    - 卡片内容：航线标题、舱位标签、当前最低价、最近记录时间、历史最低、与上一个历史点的差值、sparkline、展开按钮、删除按钮。
    - 展开区域：最近一次 `latest.flights` 的紧凑两行式明细（航班号、起降时间、航司与中转、总用时、价格），支持按价格/用时/起飞排序，默认前 10 条，超过时提供「显示全部 N 条 / 收起」，「打开本航线页面」链接指向 `route.url`。
    - 删除：模块级 `pendingDeleteKey`；第一次点击设置并把按钮文本改为「确认删除」，3 秒后恢复；第二次点击删除并 `chrome.storage.local.set({ ctripRoutes: next })`。
    - 清空：同样的二次确认，确认后写入 `{}` 并渲染空状态。
    - 空状态：文案「打开携程航班列表页后，这里会自动出现价格记录」+ 指向 `https://flights.ctrip.com/` 的链接。
    - 底部：说明数据仅保存在本机浏览器。
    - 初始化失败时在 `#app` 显示错误文案，不抛未处理异常。
    - 关键交互按钮带 `data-action="expand|delete|clear"`，便于测试定位。
  - `globalThis.__popupReady = init().catch(showError);`。

- [ ] **Step 4: 运行测试确认通过**：

```bash
node tools/run-browser-test.js test/popup-test.html
```

预期：`PASS:`，退出码 0。

- [ ] **Step 5: 截图目检**（记录结果，不提交）：

```bash
"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless=new --disable-gpu --no-first-run --window-size=400,800 --virtual-time-budget=3000 --screenshot="D:/ClaudeCode/airticket/test/.preview-popup.png" "file:///D:/ClaudeCode/airticket/test/popup-test.html"
```

确认布局没有溢出、文字没有重叠。

### Task 11: 图标与 README

**Files:**
- Create: `tools/make-icons.js`, `icons/icon16.png`, `icons/icon32.png`, `icons/icon48.png`, `icons/icon128.png`, `README.md`
- Modify: `manifest.json`

**Interfaces:**
- Produces: `icons/icon{16,32,48,128}.png`，manifest 的 `icons` 字段。

- [ ] **Step 1: 写 `tools/make-icons.js`**（纯 Node，只用 `fs`、`zlib`）：
  - 实现 PNG 写入器：签名、IHDR（8 位 RGBA）、IDAT（每行前置 filter 0）、IEND、CRC32。
  - 为 16/32/48/128 生成同构图：圆角蓝色方块背景 `#2563eb`，白色上升折线，归一化点 `(0.18,0.72) → (0.4,0.5) → (0.58,0.6) → (0.82,0.28)`，线宽 `max(1, size/12)`，圆角半径 `size*0.22`。
- [ ] **Step 2: 生成并验证尺寸**：

```bash
node tools/make-icons.js
node -e "const fs=require('fs');for(const n of [16,32,48,128]){const b=fs.readFileSync('icons/icon'+n+'.png');if(b.toString('hex',0,8)!=='89504e470d0a1a0a')throw new Error('bad png '+n);if(b.readUInt32BE(16)!==n||b.readUInt32BE(20)!==n)throw new Error('bad size '+n);}console.log('icons ok')"
```

预期：`icons ok`。

- [ ] **Step 3: 在 `manifest.json` 增加**：

```json
"icons": {
  "16": "icons/icon16.png",
  "32": "icons/icon32.png",
  "48": "icons/icon48.png",
  "128": "icons/icon128.png"
}
```

- [ ] **Step 4: 写 `README.md`**：功能、安装（Edge/Chrome 加载已解压扩展）、使用（打开携程单程列表页 → 弹窗查看）、数据与隐私（只存本地、无网络请求）、限制（只支持国内单程、只记录页面已渲染航班、价格受登录态影响、携程改版可能失效）、开发与测试命令、权限说明（仅 `storage`）。
- [ ] **Step 5: 检查 manifest 引用**：

```bash
node -e "const fs=require('fs');const m=JSON.parse(fs.readFileSync('manifest.json','utf8'));for(const p of Object.values(m.icons))if(!fs.existsSync(p))throw new Error('missing '+p);console.log('icons manifest ok')"
```

预期：`icons manifest ok`。

### Task 12: 全量验证与端到端手工检查

**Files:**
- 不新增；根据验证结果修正前述文件。

- [ ] **Step 1: 运行全部 Node 测试**：

```bash
node --test test/merge.test.js test/format.test.js
```

预期：全部 PASS。

- [ ] **Step 2: 运行全部浏览器测试**：

```bash
node tools/run-browser-test.js test/parser-test.html
node tools/run-browser-test.js test/chart-test.html
node tools/run-browser-test.js test/popup-test.html
```

预期：三次都输出 `PASS:`，退出码 0。

- [ ] **Step 3: 语法检查全部脚本**：

```bash
node --check src/background.js && node --check src/content/parser.js && node --check src/content/ctrip.js && node --check src/popup/chart.js && node --check src/popup/popup.js && node --check src/shared/format.js && node --check src/shared/merge.js
```

预期：无输出、退出码 0。

- [ ] **Step 4: 在 Edge 中重新加载扩展**（`edge://extensions` → 刷新），打开真实页面：
  `https://flights.ctrip.com/online/list/oneway-yih-cgq?depdate=2026-11-12&cabin=y_s_c_f&adult=1&child=0&infant=0`
  打开弹窗，确认：
  - 出现「宜昌 → 长春 · 11月12日」的「全部舱位」卡片；
  - 当前最低价与页面一致；
  - 展开后有航班明细列表；
  - 「打开携程页面」可用。
- [ ] **Step 5: 30 分钟节流检查**：30 分钟内刷新页面两次，确认历史点数没有增加；超过 30 分钟才允许新增点。
- [ ] **Step 6: 页内切换日期**（如 11 月 13 日），等待列表重新渲染后打开弹窗，确认出现日期为 11 月 13 日的独立卡片，且 11 月 12 日的数据未被改写。
- [ ] **Step 7: 失败处理**：若真实页面需要登录/验证码或布局已变化，记录实际现象，修正解析器后重跑 Step 1–3；不得在未验证的情况下宣称端到端通过。
- [ ] **Step 8: 汇总验证结果**：哪些自动测试通过、哪些手工步骤完成、哪些条件（如需要登录）无法在当前环境验证。

---

## 备注

- 提交由 `commit-commands:commit` 插件处理；如果用户要求提交，按任务分组提交，不混入无关文件。
- 真实页面样本来自用户本地文件，仅用于生成 `test/fixtures.js`；不把 1.1MB 的完整页面提交进仓库。
- 若后续要支持国际航线或往返，先扩展设计文档的数据模型（币种、航段）再改代码，不在本计划内顺手实现。
