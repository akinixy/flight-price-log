#!/usr/bin/env node
"use strict";

// 实机验证：用真实 Edge 加载未打包扩展（真实 background、真实 chrome.storage.local、
// 真实弹窗与仪表盘页面），并通过 CDP 把携程列表页的响应替换为离线夹具，
// 让真实内容脚本按 manifest 匹配规则注入并走完整采集链路。
// 不访问携程线上服务，避免风控与自动化合规问题。
//
// 用法：node tools/verify-real-extension.js [--keep-open] [--screenshot-dir=DIR]

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const BROWSER_CANDIDATES = [
  process.env.EDGE_PATH,
  process.env.CHROME_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

const args = process.argv.slice(2);
const keepOpen = args.includes("--keep-open");
const screenshotDirArg = args.find((a) => a.startsWith("--screenshot-dir="));
const screenshotDir = screenshotDirArg
  ? path.resolve(screenshotDirArg.slice("--screenshot-dir=".length))
  : path.join(os.tmpdir(), "ctrip-real-verify");

function findBrowser() {
  for (const candidate of BROWSER_CANDIDATES) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(200);
  }
  throw new Error("等待超时: " + label + (lastError ? " (" + lastError.message + ")" : ""));
}

// ---------------------------------------------------------------------------
// 极简 CDP 客户端
// ---------------------------------------------------------------------------
class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (event) => reject(event.error || new Error("ws error")));
    });
    this.ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id) {
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else waiter.resolve(msg.result);
        return;
      }
      const list = this.handlers.get(msg.method);
      if (list) list.forEach((handler) => handler(msg.params));
    });
  }

  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }

  send(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }

  async evaluate(expression, options) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
      ...(options || {}),
    });
    if (result.exceptionDetails) {
      const text =
        (result.exceptionDetails.exception && result.exceptionDetails.exception.description) ||
        result.exceptionDetails.text ||
        "evaluate failed";
      throw new Error(text);
    }
    return result.result ? result.result.value : undefined;
  }

  close() {
    try {
      this.ws.close();
    } catch (error) {
      // ignore
    }
  }
}

async function openTarget(debugPort, url) {
  const response = await fetch(
    "http://127.0.0.1:" + debugPort + "/json/new?" + encodeURIComponent(url),
    { method: "PUT" }
  );
  if (!response.ok) throw new Error("CDP 新建目标失败: " + response.status);
  return response.json();
}

async function connectTarget(debugPort, target) {
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.ready;
  await client.send("Runtime.enable");
  await client.send("Page.enable");
  return client;
}

// ---------------------------------------------------------------------------
// 夹具页面：把真实页面 HTML 与 GlobalSearchCriteria 脚本拼成列表页
// ---------------------------------------------------------------------------
function buildFixturePage(fixture) {
  // 夹具里的脚本片段原本位于真实页面的 try 块内，不是独立可执行脚本；
  // 解析器只读取 <script> 文本，所以用 text/plain 内联即可。
  const scriptText = fixture.searchCriteriaScript.replace(/<\/script/gi, "<\\/script");
  return fixture.domesticHtml.replace(
    "<head>",
    '<head>\n<script type="text/plain">\n' + scriptText + "\n</script>"
  );
}

// 只拦截携程列表页的文档响应，其余请求一律不碰（包括页面静态资源）。
async function installFixtureRoute(client, fixtureHtml) {
  await client.send("Fetch.enable", {
    patterns: [{ urlPattern: "https://flights.ctrip.com/online/list/*", requestStage: "Request" }],
  });
  client.on("Fetch.requestPaused", (params) => {
    if (
      params.request &&
      params.request.url.startsWith("https://flights.ctrip.com/online/list/") &&
      params.resourceType === "Document"
    ) {
      client
        .send("Fetch.fulfillRequest", {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: "Content-Type", value: "text/html; charset=utf-8" },
          ],
          body: Buffer.from(fixtureHtml, "utf8").toString("base64"),
        })
        .catch(() => {});
      return;
    }
    client.send("Fetch.continueRequest", { requestId: params.requestId }).catch(() => {});
  });
}

async function screenshot(client, name) {
  fs.mkdirSync(screenshotDir, { recursive: true });
  const result = await client.send("Page.captureScreenshot", { format: "png" });
  const file = path.join(screenshotDir, name);
  fs.writeFileSync(file, Buffer.from(result.data, "base64"));
  return file;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  const browser = findBrowser();
  if (!browser) throw new Error("找不到 Edge 或 Chrome，可用 EDGE_PATH/CHROME_PATH 指定");

  // test-fixtures.js 是给浏览器用的脚本，这里用独立上下文加载它。
  const fixtureSource = fs.readFileSync(path.join(ROOT, "test", "pages", "test-fixtures.js"), "utf8");
  const fixtureScope = { globalThis: {} };
  new Function("globalThis", fixtureSource)(fixtureScope.globalThis);
  const fixtures = fixtureScope.globalThis.CTRIP_FIXTURES;
  if (!fixtures) throw new Error("无法加载 CTRIP_FIXTURES");
  const fixtureHtml = buildFixturePage(fixtures);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ctrip-real-verify-"));
  const debugPort = 9300 + Math.floor(Math.random() * 400);
  const child = spawn(
    browser,
    [
      "--user-data-dir=" + userDataDir,
      "--remote-debugging-port=" + debugPort,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=msEdgeFirstRunExperience",
      "--headless=new",
      "--window-size=1280,1600",
      "--load-extension=" + ROOT,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  const cleanup = () => {
    try {
      child.kill();
    } catch (error) {
      // ignore
    }
  };

  const results = [];
  function check(name, condition, detail) {
    results.push({ name, pass: !!condition, detail: detail || "" });
    console.log((condition ? "PASS" : "FAIL") + "  " + name + (detail ? "  — " + detail : ""));
  }

  const context = {};

  try {
    // 1. 等待浏览器就绪，找到本扩展的 service worker，获得扩展 ID
    let targets = [];
    await waitFor(async () => {
      const response = await fetch("http://127.0.0.1:" + debugPort + "/json/list");
      targets = await response.json();
      return targets.some(
        (t) => t.type === "service_worker" && t.url.endsWith("/src/background.js")
      );
    }, 15000, "扩展 service worker");

    const swTarget = targets.find(
      (t) => t.type === "service_worker" && t.url.endsWith("/src/background.js")
    );
    const extensionId = new URL(swTarget.url).host;
    context.extensionId = extensionId;
    check("扩展已加载并启动 background service worker", !!extensionId, "ID " + extensionId);

    // 2. 打开仪表盘真实页面（options_ui），确认页面正常渲染
    const dashboardTarget = await openTarget(
      debugPort,
      "chrome-extension://" + extensionId + "/src/dashboard/dashboard.html"
    );
    const dashboard = await connectTarget(debugPort, dashboardTarget);
    context.dashboard = dashboard;
    await waitFor(
      () => dashboard.evaluate("document.getElementById('summary') && document.querySelectorAll('.summary-card').length > 0"),
      10000,
      "仪表盘初始渲染"
    );
    const dashInitial = await dashboard.evaluate(`(() => ({
      subtitle: document.querySelector('.dashboard-subtitle')?.textContent.trim(),
      summaryCards: document.querySelectorAll('.summary-card').length,
      emptyPanels: [...document.querySelectorAll('.empty-panel')].map(e => e.textContent.trim()),
      exportDisabled: document.getElementById('exportReportButton')?.disabled
    }))()`);
    check(
      "仪表盘真实页面加载且空状态正确",
      /关注航班后对比/.test(dashInitial.subtitle || "") &&
        dashInitial.summaryCards === 6 &&
        dashInitial.emptyPanels.includes("暂无航线数据") &&
        dashInitial.exportDisabled === true,
      JSON.stringify(dashInitial)
    );

    // 3. 打开弹窗真实页面，确认初始空状态
    const popupTarget = await openTarget(
      debugPort,
      "chrome-extension://" + extensionId + "/src/popup/popup.html"
    );
    const popup = await connectTarget(debugPort, popupTarget);
    context.popup = popup;
    await waitFor(
      () => popup.evaluate("document.getElementById('app') && document.getElementById('app').children.length > 0"),
      10000,
      "弹窗初始渲染"
    );
    const popupInitial = await popup.evaluate(`(() => ({
      title: document.querySelector('.popup-title')?.textContent.trim(),
      settings: document.querySelectorAll('.setting-checkbox').length,
      prompt: document.querySelectorAll('.pick-prompt').length,
      cards: document.querySelectorAll('.route-card').length
    }))()`);
    check(
      "弹窗真实页面加载且空状态正确",
      popupInitial.title === "航班价格记录簿" && popupInitial.cards === 0,
      JSON.stringify(popupInitial)
    );

    // 4. 真实内容脚本采集：打开携程列表 URL，响应由 CDP 替换成离线夹具
    const listUrl =
      "https://flights.ctrip.com/online/list/oneway-yih-cgq?depdate=2026-11-12&cabin=y_s_c_f&adult=1&child=0&infant=0";
    const pageTarget = await openTarget(debugPort, "about:blank");
    const page = await connectTarget(debugPort, pageTarget);
    context.page = page;
    await installFixtureRoute(page, fixtureHtml);
    await page.send("Page.navigate", { url: listUrl });

    // 夹具页面是静态的；真实携程页在加载后会持续变更 DOM。
    // 内容脚本在 document_idle 注入（readyState 变为 complete 之后）后靠
    // MutationObserver 触发解析，所以等页面完整加载后再模拟一次 DOM 更新。
    await waitFor(
      () =>
        page.evaluate(
          "document.readyState === 'complete' && document.querySelectorAll('.flight-item').length > 0"
        ),
      15000,
      "夹具页面完整加载"
    );
    await sleep(500);
    await page.evaluate(`(() => {
      const marker = document.createElement('div');
      marker.setAttribute('data-ctrip-test-mutation', '1');
      marker.style.display = 'none';
      document.body.appendChild(marker);
      return true;
    })()`);

    // 等待真实内容脚本完成解析 + 自动采集 + 后台写盘
    const stored = await waitFor(async () => {
      const data = await popup.evaluate(
        "chrome.storage.local.get(['ctripRoutes', 'ctripSettings', 'ctripDeleted', 'ctripClearedAt'])"
      );
      const keys = Object.keys((data && data.ctripRoutes) || {});
      return keys.length > 0 ? data : null;
    }, 45000, "真实内容脚本写入 ctripRoutes");
    context.stored = stored;

    const routeKeys = Object.keys(stored.ctripRoutes || {});
    const firstRoute = stored.ctripRoutes[routeKeys[0]];
    check(
      "真实内容脚本通过 background 写入 ctripRoutes",
      routeKeys.length === 1 && routeKeys[0].startsWith("oneway:YIH-CGQ:2026-11-12:"),
      routeKeys.join(", ")
    );
    check(
      "写入数据包含航班与每班价格序列",
      !!(firstRoute && firstRoute.latest && firstRoute.latest.flights.length > 0 &&
        firstRoute.flightHistory && Object.keys(firstRoute.flightHistory).length > 0),
      firstRoute
        ? "flights=" + firstRoute.latest.flights.length + ", series=" + Object.keys(firstRoute.flightHistory).length
        : "无"
    );
    // 存储键约束检查
    const storedKeys = Object.keys(stored).filter((k) => stored[k] !== undefined);
    const allowedKeys = ["ctripRoutes", "ctripSettings", "ctripDeleted", "ctripClearedAt"];
    check(
      "只使用约定的四个存储键",
      storedKeys.every((k) => allowedKeys.includes(k)),
      storedKeys.join(", ")
    );

    // 5. 弹窗通过 onChanged 自动刷新，展示真实采集到的航线
    await waitFor(
      () => popup.evaluate("document.querySelectorAll('.route-card').length > 0"),
      10000,
      "弹窗展示采集结果"
    );
    const popupAfterCollect = await popup.evaluate(`(() => ({
      cards: document.querySelectorAll('.route-card').length,
      title: document.querySelector('.route-title, .route-card-title, .card-title')?.textContent.trim() || '',
      prompt: document.querySelectorAll('.pick-prompt').length,
      oldPrice: document.querySelectorAll('.current-price, .history-min, .flight-badge').length,
      pickButtons: document.querySelectorAll('.flight-pick').length,
      headerActions: [...document.querySelectorAll('.popup-header .header-actions [data-action]')].map(e => e.getAttribute('data-action')),
      clearInHeader: !!document.querySelector('.popup-header [data-action="clear"]'),
      body: document.querySelector('.route-card')?.textContent.replace(/\\s+/g, ' ').trim().slice(0, 200)
    }))()`);
    check(
      "弹窗展示真实采集结果且不再以最低价为核心",
      popupAfterCollect.cards === 1 &&
        popupAfterCollect.oldPrice === 0 &&
        popupAfterCollect.prompt === 1 &&
        popupAfterCollect.pickButtons > 0 &&
        popupAfterCollect.clearInHeader === true &&
        popupAfterCollect.headerActions.indexOf('open-ctrip') !== -1 &&
        popupAfterCollect.headerActions.indexOf('open-dashboard') !== -1,
      JSON.stringify(popupAfterCollect)
    );

    // 6. 弹窗里展开明细、关注、取消、再次关注
    const expandInfo = await popup.evaluate(`(() => {
      const btn = document.querySelector('.route-card [data-action="expand"]');
      if (!btn) return { clicked: false };
      if (btn.getAttribute('aria-expanded') === 'false') btn.click();
      return { clicked: true, expanded: btn.getAttribute('aria-expanded') };
    })()`);
    await waitFor(
      () => popup.evaluate("document.querySelectorAll('.route-card .flight-row').length > 0"),
      5000,
      "弹窗展开航班明细"
    );
    const popupRows = await popup.evaluate(`(() => ({
      rows: document.querySelectorAll('.route-card .flight-row').length,
      picks: document.querySelectorAll('.route-card .flight-row .flight-pick').length,
      badge: document.querySelectorAll('.flight-badge').length
    }))()`);
    check(
      "弹窗明细行可展开且提供关注按钮",
      expandInfo.clicked && popupRows.rows > 0 && popupRows.picks === popupRows.rows && popupRows.badge === 0,
      JSON.stringify(popupRows)
    );

    const pickResult = await popup.evaluate(`(() => {
      const btn = document.querySelector('.route-card .flight-row .flight-pick');
      btn.click();
      return true;
    })()`);
    await waitFor(
      () => popup.evaluate("document.querySelectorAll('.selected-flight').length > 0"),
      5000,
      "弹窗关注后出现已关注行"
    );
    const popupPicked = await popup.evaluate(`(() => {
      const row = document.querySelector('.selected-flight');
      return {
        selected: document.querySelectorAll('.selected-flight').length,
        cardSelected: document.querySelectorAll('.route-card.has-selected').length,
        highlighted: document.querySelectorAll('.route-card .flight-row.is-selected').length,
        text: row ? row.textContent.replace(/\\s+/g, ' ').trim() : '',
        pressed: document.querySelector('.route-card .flight-row .flight-pick')?.getAttribute('aria-pressed')
      };
    })()`);
    const settingsAfterPick = await popup.evaluate(
      "chrome.storage.local.get('ctripSettings').then(d => d.ctripSettings || {})"
    );
    const selectedMap = settingsAfterPick.selectedFlights || {};
    const groupKey = Object.keys(selectedMap)[0];
    check(
      "弹窗关注写入 ctripSettings.selectedFlights 并刷新卡片",
      popupPicked.selected === 1 &&
        popupPicked.cardSelected === 1 &&
        popupPicked.highlighted === 1 &&
        popupPicked.pressed === "true" &&
        !!groupKey &&
        Array.isArray(selectedMap[groupKey]) &&
        selectedMap[groupKey].length === 1,
      JSON.stringify({ selectedMap, text: popupPicked.text })
    );

    // 7. 仪表盘通过 onChanged 实时同步关注航班选择
    await waitFor(
      () => dashboard.evaluate("document.querySelectorAll('.selected-bar').length > 0"),
      10000,
      "仪表盘同步已关注航班"
    );
    const dashPicked = await dashboard.evaluate(`(() => ({
      bar: document.querySelectorAll('.selected-bar').length,
      chips: [...document.querySelectorAll('.selected-chip')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
      matrixRows: document.querySelectorAll('#matrix tbody tr').length,
      selectedRows: document.querySelectorAll('#matrix tr.is-selected-row').length,
      pickButtons: document.querySelectorAll('.matrix-pick').length,
      dateCards: document.querySelectorAll('.date-card').length,
      dateCardPicks: document.querySelectorAll('.date-card-pick').length,
      trendRows: document.querySelectorAll('.trend-flight-row').length,
      trendFilter: !!document.querySelector('.trend-picker-filter'),
      trendActive: document.querySelectorAll('.trend-flight-row.is-active').length,
      hint: document.getElementById('dateHint')?.textContent.trim(),
      bestBadges: document.querySelectorAll('.best-badge, .date-card.is-best, tr.is-best-row, .best-cell').length
    }))()`);
    check(
      "仪表盘实时同步已关注航班（chip、矩阵高亮、日期对比、提示）",
      dashPicked.bar === 1 &&
        dashPicked.chips.length === 1 &&
        dashPicked.selectedRows === 1 &&
        dashPicked.dateCards === 1 &&
        dashPicked.dateCardPicks === 1 &&
        dashPicked.trendRows >= 1 &&
        dashPicked.trendFilter === true &&
        dashPicked.trendActive === 1 &&
        dashPicked.bestBadges === 0 &&
        /已关注 1 班航班/.test(dashPicked.hint || ""),
      JSON.stringify(dashPicked)
    );

    // 8. 真实跨页面写入：在仪表盘取消 chip，弹窗同步恢复
    await dashboard.evaluate(`document.querySelector('.selected-chip-remove').click()`);
    await waitFor(
      () => popup.evaluate("document.querySelectorAll('.selected-flight').length === 0 && document.querySelectorAll('.pick-prompt').length === 1"),
      10000,
      "仪表盘取消后弹窗同步"
    );
    const syncBack = await popup.evaluate(`(() => ({
      selected: document.querySelectorAll('.selected-flight').length,
      prompt: document.querySelectorAll('.pick-prompt').length,
      cardSelected: document.querySelectorAll('.route-card.has-selected').length
    }))()`);
    check(
      "仪表盘取消关注航班后弹窗实时同步恢复",
      syncBack.selected === 0 && syncBack.prompt === 1 && syncBack.cardSelected === 0,
      JSON.stringify(syncBack)
    );

    // 9. 截图
    const shotDashboard = await screenshot(dashboard, "dashboard-picked.png");
    // 为截图再选一次，保证仪表盘截图有内容
    await dashboard.evaluate(`document.querySelector('.matrix-pick')?.click()`);
    await waitFor(
      () => dashboard.evaluate("document.querySelectorAll('.selected-bar').length > 0"),
      5000,
      "截图前重新选择"
    );
    await popup.evaluate(`(() => {
      const btn = document.querySelector('.route-card [data-action="expand"]');
      if (btn && btn.getAttribute('aria-expanded') === 'false') btn.click();
    })()`);
    await waitFor(
      () => popup.evaluate("document.querySelectorAll('.route-card .flight-row .flight-pick').length > 0"),
      5000,
      "截图前展开弹窗"
    );
    const shotPopup = await screenshot(popup, "popup-picked.png");
    const shotDashboardPicked = await screenshot(dashboard, "dashboard-selected.png");
    context.screenshots = { shotPopup, shotDashboardPicked, shotDashboard };
    check("真实页面截图已保存", true, screenshotDir);

    // 10. 后台消息协议实机验证：清空（弹窗二次确认）走真实 background 队列
    await popup.evaluate(`document.querySelector('[data-action="clear"]')?.click()`);
    await waitFor(
      () => popup.evaluate("document.querySelector('[data-action=\"clear\"]')?.textContent === '确认清空'"),
      5000,
      "弹窗清空按钮进入确认状态"
    );
    await popup.evaluate(`document.querySelector('[data-action="clear"]')?.click()`);
    await waitFor(
      () => popup.evaluate("document.querySelectorAll('.route-card').length === 0"),
      10000,
      "弹窗清空后卡片消失"
    );
    const afterClear = await popup.evaluate(
      "chrome.storage.local.get(['ctripRoutes', 'ctripClearedAt']).then(d => ({ routes: Object.keys(d.ctripRoutes || {}).length, clearedAt: typeof d.ctripClearedAt === 'number', clearButtonGone: !document.querySelector('[data-action=\"clear\"]') }))"
    );
    check(
      "弹窗清空经真实 background 生效并写入 ctripClearedAt",
      afterClear.routes === 0 && afterClear.clearedAt === true && afterClear.clearButtonGone === true,
      JSON.stringify(afterClear)
    );

    // 10b. 仪表盘导出/导入数据走真实页面与后台队列
    const dashboardBackup = await dashboard.evaluate(`(() => ({
      hasExport: !!document.querySelector('.dashboard-actions [data-action="export"]'),
      hasImport: !!document.querySelector('.dashboard-actions [data-action="import"]'),
      hasImportFile: !!document.querySelector('.dashboard-actions [data-action="import-file"]')
    }))()`);
    check(
      "仪表盘提供导出数据与导入数据入口",
      dashboardBackup.hasExport && dashboardBackup.hasImport && dashboardBackup.hasImportFile,
      JSON.stringify(dashboardBackup)
    );
    const importResult = await dashboard.evaluate(`(async () => {
      const route = {
        key: "oneway:SHA-CAN:2026-12-20:y",
        flightWay: "oneway",
        originCode: "SHA", originName: "上海",
        destCode: "CAN", destName: "广州",
        departDate: "2026-12-20", cabin: "y", currency: "CNY",
        url: "https://flights.ctrip.com/online/list/oneway-sha-can?depdate=2026-12-20&cabin=y",
        createdAt: 1700, updatedAt: 1700,
        latest: {
          t: 1700, minPrice: 620, minFlightNo: "MU9001",
          flights: [{ no: "MU9001", airline: "东方航空", departTime: "09:00", arriveTime: "11:30", transfers: 0, price: 620 }]
        },
        history: [{ t: 1700, minPrice: 620, minFlightNo: "MU9001" }]
      };
      const input = document.getElementById('importDataFile');
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify({ app: "flight-price-log", version: 2, routes: { [route.key]: route } })], 'backup.json', { type: 'application/json' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change'));
      const start = Date.now();
      while (Date.now() - start < 5000) {
        const options = [...document.querySelectorAll('#groupSelect option')].map(o => o.textContent);
        if (options.some(t => t.indexOf('上海 → 广州') !== -1)) break;
        await new Promise(r => setTimeout(r, 100));
      }
      const data = await chrome.storage.local.get('ctripRoutes');
      return {
        stored: !!data.ctripRoutes[route.key],
        hasGroup: [...document.querySelectorAll('#groupSelect option')].some(o => o.textContent.indexOf('上海 → 广州') !== -1),
        notice: document.querySelector('.dashboard-notice')?.textContent.trim() || ''
      };
    })()`);
    check(
      "仪表盘导入数据经真实 background 合并并刷新界面",
      importResult.stored && importResult.hasGroup && /已导入 1 条航线/.test(importResult.notice),
      JSON.stringify(importResult)
    );

    // 11. 内容脚本面对 whaleguard 拦截页应停止采集（不写数据）
    // 先清掉第 10b 步导入的航线，确保下面的断言只检查拦截页本身不写数据。
    await popup.evaluate(
      "chrome.runtime.sendMessage({ type: 'CLEAR_ALL' }).then(r => r && r.ok)"
    );
    const blockHtml =
      "<!DOCTYPE html><html><head><title>blocked</title></head><body><div>whaleguard block</div></body></html>";
    const blockTarget = await openTarget(debugPort, "about:blank");
    const blockPage = await connectTarget(debugPort, blockTarget);
    context.blockPage = blockPage;
    await installFixtureRoute(blockPage, blockHtml);
    await blockPage.send("Page.navigate", { url: listUrl });
    await sleep(2500);
    const afterBlock = await popup.evaluate(
      "chrome.storage.local.get('ctripRoutes').then(d => Object.keys(d.ctripRoutes || {}).length)"
    );
    check(
      "whaleguard 拦截页不写入数据",
      afterBlock === 0,
      "routes=" + afterBlock
    );

    if (keepOpen) {
      console.log("\n--keep-open：按 Ctrl+C 结束并关闭浏览器");
      await new Promise(() => {});
    }
  } finally {
    Object.values(context).forEach((client) => {
      if (client && typeof client.close === "function") client.close();
    });
    cleanup();
    await sleep(500);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      // 浏览器退出前可能仍占用文件，忽略即可。
    }
  }

  const failed = results.filter((item) => !item.pass);
  console.log("\n=== 实机验证结果 ===");
  console.log("通过 " + (results.length - failed.length) + " / " + results.length);
  if (failed.length) {
    for (const item of failed) console.log("FAILED: " + item.name + " — " + item.detail);
    return 1;
  }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error("实机验证失败: " + (error && error.stack ? error.stack : error));
    process.exit(2);
  }
);
