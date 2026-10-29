(function () {
  "use strict";

  var ROUTES_KEY = "ctripRoutes";
  var CONFIRM_RESET_MS = 3000;
  var FLIGHT_LIMIT = 10;
  var EMPTY_TEXT = "打开携程航班列表页后，这里会自动出现价格记录";
  var CTRIP_URL = "https://flights.ctrip.com/";

  var app = document.getElementById("app");
  var currentRoutes = {};

  var pendingDeleteKey = null;
  var pendingDeleteButton = null;
  var deleteTimer = null;

  var pendingClear = false;
  var pendingClearButton = null;
  var clearTimer = null;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function isFiniteNumber(value) {
    return typeof value === "number" && isFinite(value);
  }

  function formatPrice(value) {
    return isFiniteNumber(value) ? CtripFormat.formatPrice(value) : "—";
  }

  function formatDateLabel(value) {
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return CtripFormat.formatDateLabel(value);
    }
    return value || "—";
  }

  function formatTimestamp(value) {
    return isFiniteNumber(value) ? CtripFormat.formatTimestamp(value) : "—";
  }

  function getHistory(route) {
    return route && Array.isArray(route.history) ? route.history : [];
  }

  function historyMinPrice(route) {
    var history = getHistory(route);
    var min = null;
    for (var i = 0; i < history.length; i += 1) {
      var point = history[i];
      if (!point || !isFiniteNumber(point.minPrice)) continue;
      if (min === null || point.minPrice < min) min = point.minPrice;
    }
    if (min === null && route && route.latest && isFiniteNumber(route.latest.minPrice)) {
      min = route.latest.minPrice;
    }
    return min;
  }

  function getLatest(route) {
    return route && route.latest && typeof route.latest === "object"
      ? route.latest
      : {};
  }

  function routeTitle(route) {
    var origin = route.originName || route.originCode || "未知";
    var dest = route.destName || route.destCode || "未知";
    return origin + " → " + dest + " · " + formatDateLabel(route.departDate);
  }

  function deltaText(route, latest) {
    var history = getHistory(route);
    if (history.length < 2) return "首次记录";
    var previous = history[history.length - 2];
    if (
      !previous ||
      !isFiniteNumber(previous.minPrice) ||
      !isFiniteNumber(latest.minPrice)
    ) {
      return "";
    }
    return "较上次 " + CtripFormat.formatDelta(latest.minPrice, previous.minPrice);
  }

  function deltaClass(route, latest) {
    var history = getHistory(route);
    if (history.length < 2) return "delta-first";
    var previous = history[history.length - 2];
    if (
      !previous ||
      !isFiniteNumber(previous.minPrice) ||
      !isFiniteNumber(latest.minPrice)
    ) {
      return "delta-flat";
    }
    if (latest.minPrice > previous.minPrice) return "delta-up";
    if (latest.minPrice < previous.minPrice) return "delta-down";
    return "delta-flat";
  }

  function transfersLabel(transfers) {
    if (!isFiniteNumber(transfers)) return "—";
    return transfers === 0 ? "直飞" : transfers + "次中转";
  }

  function safeText(value) {
    return value === undefined || value === null || value === ""
      ? "—"
      : String(value);
  }

  function sortRoutes(routes) {
    var entries = [];
    Object.keys(routes).forEach(function (storageKey) {
      var route = routes[storageKey];
      if (route && typeof route === "object") {
        entries.push({ storageKey: storageKey, route: route });
      }
    });
    entries.sort(function (a, b) {
      var aTime = isFiniteNumber(a.route.updatedAt) ? a.route.updatedAt : 0;
      var bTime = isFiniteNumber(b.route.updatedAt) ? b.route.updatedAt : 0;
      return bTime - aTime;
    });
    return entries;
  }

  function buildHeader() {
    var header = el("header", "popup-header");
    var title = el("h1", "popup-title", "航班价格趋势");
    header.appendChild(title);
    // 通用入口放在头部常驻，有记录时不用滚到列表底部才能找到。
    header.appendChild(buildCtripLink("header-link"));
    return header;
  }

  function buildFooter() {
    return el("footer", "popup-footer", "数据仅保存在本机浏览器");
  }

  // 空状态使用的携程入口链接。
  function buildCtripLink(className) {
    var link = el("a", className, "前往携程航班列表");
    link.setAttribute("href", CTRIP_URL);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    return link;
  }

  function buildEmptyView() {
    var view = el("div", "empty-view");
    view.appendChild(el("p", "empty-state", EMPTY_TEXT));
    view.appendChild(buildCtripLink("empty-link"));
    return view;
  }

  function buildFlightRow(flight) {
    var data = flight && typeof flight === "object" ? flight : {};
    var row = el("tr");

    var noCell = el("td", "flight-no");
    noCell.appendChild(el("span", "flight-code", safeText(data.no)));
    var subParts = [];
    var airline = safeText(data.airline);
    if (airline !== "—") subParts.push(airline);
    subParts.push(transfersLabel(data.transfers));
    noCell.appendChild(el("span", "flight-sub", subParts.join(" · ")));
    row.appendChild(noCell);

    row.appendChild(
      el(
        "td",
        "flight-time",
        safeText(data.departTime) + "–" + safeText(data.arriveTime)
      )
    );
    row.appendChild(
      el(
        "td",
        "flight-duration",
        CtripFormat.formatDuration(data.departTime, data.arriveTime)
      )
    );
    row.appendChild(el("td", "flight-price", formatPrice(data.price)));
    return row;
  }

  function buildFlightTable(latest) {
    var wrap = el("div", "flight-table-wrap");
    var table = el("table", "flight-table");

    var thead = el("thead");
    var headRow = el("tr");
    ["航班", "时间", "总用时", "价格"].forEach(function (label) {
      var th = el("th", null, label);
      th.setAttribute("scope", "col");
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    var tbody = el("tbody");
    var allFlights =
      latest && Array.isArray(latest.flights) ? latest.flights : [];
    var expanded = false;
    var toggle = null;

    function renderRows() {
      tbody.textContent = "";
      var visible = expanded
        ? allFlights
        : allFlights.slice(0, FLIGHT_LIMIT);

      if (visible.length === 0) {
        var emptyRow = el("tr");
        var emptyCell = el("td", "table-empty", "暂无航班明细");
        emptyCell.setAttribute("colspan", "4");
        emptyRow.appendChild(emptyCell);
        tbody.appendChild(emptyRow);
        return;
      }

      visible.forEach(function (flight) {
        tbody.appendChild(buildFlightRow(flight));
      });
    }

    if (allFlights.length > FLIGHT_LIMIT) {
      toggle = el("button", "flight-table-toggle");
      toggle.type = "button";
      toggle.setAttribute("data-action", "show-all-flights");
      toggle.textContent = "显示全部 " + allFlights.length + " 条";
      toggle.addEventListener("click", function () {
        expanded = !expanded;
        renderRows();
        toggle.textContent = expanded
          ? "收起"
          : "显示全部 " + allFlights.length + " 条";
      });
    }

    renderRows();
    table.appendChild(tbody);
    wrap.appendChild(table);
    if (toggle) wrap.appendChild(toggle);
    return wrap;
  }

  function buildDetails(route, latest, detailsId) {
    var details = el("div", "details");
    details.id = detailsId;
    details.hidden = true;

    var chart = el("div", "chart");
    chart.appendChild(CtripChart.buildLineChart(getHistory(route)));
    details.appendChild(chart);

    var linkRow = el("div", "link-row");
    var link = el("a", "ctrip-link", "打开本航线页面");
    link.setAttribute("href", typeof route.url === "string" ? route.url : CTRIP_URL);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    linkRow.appendChild(link);
    details.appendChild(linkRow);
    details.appendChild(el("div", "details-title", "最近一次快照"));
    details.appendChild(buildFlightTable(latest));
    return details;
  }

  function buildRouteCard(storageKey, route, index) {
    var card = el("article", "route-card");
    if (typeof route.key === "string") card.setAttribute("data-key", route.key);

    var latest = getLatest(route);

    var head = el("div", "route-head");
    var titleRow = el("div", "route-title-row");
    titleRow.appendChild(el("h2", "route-title", routeTitle(route)));
    titleRow.appendChild(
      el("span", "cabin-tag", CtripFormat.formatCabin(route.cabin || ""))
    );
    head.appendChild(titleRow);

    var priceRow = el("div", "price-row");
    priceRow.appendChild(el("span", "current-price", formatPrice(latest.minPrice)));
    priceRow.appendChild(
      el("span", "delta " + deltaClass(route, latest), deltaText(route, latest))
    );
    head.appendChild(priceRow);
    card.appendChild(head);

    var meta = el("div", "meta-row");
    meta.appendChild(
      el("span", "last-seen", "最近记录 " + formatTimestamp(latest.t))
    );
    meta.appendChild(
      el(
        "span",
        "history-min",
        "历史最低 " + formatPrice(historyMinPrice(route))
      )
    );
    card.appendChild(meta);

    var actions = el("div", "card-actions");
    var sparkline = el("span", "sparkline");
    sparkline.appendChild(CtripChart.buildSparkline(getHistory(route)));
    actions.appendChild(sparkline);

    var detailsId = "route-details-" + index;
    var expandButton = el("button", "button button-expand", "展开详情");
    expandButton.setAttribute("type", "button");
    expandButton.setAttribute("data-action", "expand");
    expandButton.setAttribute("aria-expanded", "false");
    expandButton.setAttribute("aria-controls", detailsId);
    actions.appendChild(expandButton);

    var deleteButton = el("button", "button button-danger", "删除");
    deleteButton.setAttribute("type", "button");
    deleteButton.setAttribute("data-action", "delete");
    deleteButton.addEventListener("click", function () {
      handleDeleteClick(storageKey, deleteButton);
    });
    actions.appendChild(deleteButton);
    card.appendChild(actions);

    var details = buildDetails(route, latest, detailsId);
    expandButton.addEventListener("click", function () {
      var willShow = details.hidden;
      details.hidden = !willShow;
      expandButton.setAttribute("aria-expanded", willShow ? "true" : "false");
      expandButton.textContent = willShow ? "收起详情" : "展开详情";
    });
    card.appendChild(details);

    return card;
  }

  function buildClearButton() {
    var wrap = el("div", "bottom-actions");
    var button = el("button", "button button-clear", "清空全部数据");
    button.setAttribute("type", "button");
    button.setAttribute("data-action", "clear");
    button.addEventListener("click", function () {
      handleClearClick(button);
    });
    wrap.appendChild(button);
    return wrap;
  }

  function resetDeleteConfirm() {
    if (deleteTimer !== null) {
      clearTimeout(deleteTimer);
      deleteTimer = null;
    }
    if (pendingDeleteButton && pendingDeleteButton.isConnected) {
      pendingDeleteButton.textContent = "删除";
      pendingDeleteButton.classList.remove("is-confirming");
    }
    pendingDeleteKey = null;
    pendingDeleteButton = null;
  }

  function resetClearConfirm() {
    if (clearTimer !== null) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
    if (pendingClearButton && pendingClearButton.isConnected) {
      pendingClearButton.textContent = "清空全部数据";
      pendingClearButton.classList.remove("is-confirming");
    }
    pendingClear = false;
    pendingClearButton = null;
  }

  function handleDeleteClick(key, button) {
    if (!key) return;

    if (pendingDeleteKey === key) {
      confirmDelete(key);
      return;
    }

    resetDeleteConfirm();
    pendingDeleteKey = key;
    pendingDeleteButton = button;
    button.textContent = "确认删除";
    button.classList.add("is-confirming");
    deleteTimer = setTimeout(resetDeleteConfirm, CONFIRM_RESET_MS);
  }

  async function confirmDelete(key) {
    resetDeleteConfirm();

    var next = {};
    Object.keys(currentRoutes).forEach(function (routeKey) {
      if (routeKey !== key) next[routeKey] = currentRoutes[routeKey];
    });

    try {
      await chrome.storage.local.set({ ctripRoutes: next });
    } catch (error) {
      showError(error);
      return;
    }

    render(next);
  }

  function handleClearClick(button) {
    if (pendingClear) {
      confirmClear();
      return;
    }

    resetClearConfirm();
    pendingClear = true;
    pendingClearButton = button;
    button.textContent = "确认清空";
    button.classList.add("is-confirming");
    clearTimer = setTimeout(resetClearConfirm, CONFIRM_RESET_MS);
  }

  async function confirmClear() {
    resetClearConfirm();

    try {
      await chrome.storage.local.set({ ctripRoutes: {} });
    } catch (error) {
      showError(error);
      return;
    }

    render({});
  }

  function render(routes) {
    var safeRoutes =
      routes && typeof routes === "object" ? routes : {};

    resetDeleteConfirm();
    resetClearConfirm();

    currentRoutes = safeRoutes;

    app.textContent = "";
    app.appendChild(buildHeader());

    var entries = sortRoutes(safeRoutes);

    if (entries.length === 0) {
      app.appendChild(buildEmptyView());
    } else {
      var list = el("main", "route-list");
      entries.forEach(function (entry, index) {
        list.appendChild(buildRouteCard(entry.storageKey, entry.route, index));
      });
      app.appendChild(list);
      app.appendChild(buildClearButton());
    }

    app.appendChild(buildFooter());
  }

  function showError(error) {
    var message =
      error && error.message ? String(error.message) : "请稍后重试。";

    resetDeleteConfirm();
    resetClearConfirm();

    app.textContent = "";
    app.appendChild(buildHeader());

    var panel = el("div", "error-state");
    panel.setAttribute("role", "alert");
    panel.appendChild(el("p", "error-title", "加载数据失败"));
    panel.appendChild(el("p", "error-message", message));
    app.appendChild(panel);

    app.appendChild(buildFooter());
  }

  async function init() {
    var data = await chrome.storage.local.get(ROUTES_KEY);
    render(data && data[ROUTES_KEY] ? data[ROUTES_KEY] : {});

    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName && areaName !== "local") return;
      if (!changes || !changes[ROUTES_KEY]) return;
      render(changes[ROUTES_KEY].newValue || {});
    });
  }

  globalThis.__popupReady = init().catch(showError);
})();
