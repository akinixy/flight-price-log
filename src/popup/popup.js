(function () {
  "use strict";

  var ROUTES_KEY = "ctripRoutes";
  var SETTINGS_KEY = "ctripSettings";
  var CONFIRM_RESET_MS = 3000;
  var FLIGHT_LIMIT = 10;
  var SORT_MODES = [
    { key: "price", label: "价格" },
    { key: "duration", label: "用时" },
    { key: "depart", label: "起飞" },
  ];
  var EMPTY_TEXT = "打开携程航班列表页后，这里会自动出现价格记录";
  var CTRIP_URL = "https://flights.ctrip.com/";

  var app = document.getElementById("app");
  var currentRoutes = {};

  // 弹窗重渲染时保持用户的展开状态和航班排序选择。
  var expandedKeys = Object.create(null);
  var flightSortState = Object.create(null);
  // 「显示全部航班」的展开状态也按航线保存，重渲染后保持。
  var flightListExpanded = Object.create(null);
  var autoCollectEnabled = true;
  // 合适航班按「出发地-目的地:舱位」保存在 ctripSettings.selectedFlights。
  var selectedFlights = {};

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

  function getLatest(route) {
    return route && route.latest && typeof route.latest === "object"
      ? route.latest
      : {};
  }

  function transfersLabel(transfers) {
    if (!isFiniteNumber(transfers)) return "—";
    return transfers === 0 ? "直飞" : transfers + "次中转";
  }

  // 与仪表盘的航线组键一致，合适航班才能在两处共用。
  function selectionKey(route) {
    if (!route || typeof route !== "object") return "";
    return (
      String(route.originCode || "") +
      "-" +
      String(route.destCode || "") +
      ":" +
      String(route.cabin || "")
    );
  }

  function selectedIdentities(route) {
    var list = selectedFlights[selectionKey(route)];
    return Array.isArray(list) ? list : [];
  }

  function seriesLastTwoPrices(series) {
    var list = series && Array.isArray(series.samples) ? series.samples : [];
    var prices = [];
    for (var i = 0; i < list.length; i += 1) {
      var sample = list[i];
      if (!Array.isArray(sample) || sample.length < 2) continue;
      if (isFiniteNumber(sample[1])) prices.push(sample[1]);
    }
    return prices.slice(-2);
  }

  function pickedFlightRows(route) {
    var latest = getLatest(route);
    var flights = Array.isArray(latest.flights) ? latest.flights : [];
    var history =
      route && route.flightHistory && typeof route.flightHistory === "object"
        ? route.flightHistory
        : {};
    var rows = [];
    selectedIdentities(route).forEach(function (identity) {
      var found = CtripFlight.findFlightByIdentity(flights, identity);
      var series = history[identity];
      var fallback = String(identity).split("|");
      var base = found || series || {
        no: fallback[0] || "",
        departTime: fallback[1] || "",
        arriveTime: fallback[2] || "",
      };
      var prices = seriesLastTwoPrices(series);
      var price = found && isFiniteNumber(found.price)
        ? found.price
        : prices.length
          ? prices[prices.length - 1]
          : isFiniteNumber(series && series.latestPrice)
            ? series.latestPrice
            : null;
      var delta = "";
      var deltaClassName = "delta-first";
      if (!found) {
        // 价格位置已经显示「本次未出现」，这里不再重复。
        delta = "";
        deltaClassName = "delta-flat";
      } else if (prices.length >= 2) {
        delta = "较上次 " + CtripFormat.formatDelta(price, prices[0]);
        deltaClassName =
          price > prices[0]
            ? "delta-up"
            : price < prices[0]
              ? "delta-down"
              : "delta-flat";
      } else if (prices.length === 1) {
        delta = "首次记录";
      }
      rows.push({
        identity: identity,
        pickKey: selectionKey(route),
        no: base.no || "",
        airline: base.airline || "",
        departTime: base.departTime || "",
        arriveTime: base.arriveTime || "",
        transfers: base.transfers,
        price: price,
        missing: !found,
        delta: delta,
        deltaClass: deltaClassName,
      });
    });
    return rows;
  }

  function toggleSelected(pickKey, identity) {
    if (!pickKey || !identity) return;
    var list = Array.isArray(selectedFlights[pickKey])
      ? selectedFlights[pickKey].slice()
      : [];
    var index = list.indexOf(identity);
    if (index === -1) list.push(identity);
    else list.splice(index, 1);

    selectedFlights = CtripFlight.mergeSelectedFlights(
      selectedFlights,
      pickKey,
      list
    );
    saveSettings({}, { groupKey: pickKey, list: list });
    render(currentRoutes);
  }

  function safeText(value) {
    return value === undefined || value === null || value === ""
      ? "—"
      : String(value);
  }

  // 按「出发地/目的地」分组：组内按出发日期从早到晚，组间按组内最近一次
  // 记录时间。不同航线之间比较价格或日期没有意义，所以不提供航线排序。
  function buildRouteGroups(routes) {
    var groups = [];
    var byKey = Object.create(null);

    Object.keys(routes).forEach(function (storageKey) {
      var route = routes[storageKey];
      if (!route || typeof route !== "object") return;

      var groupKey =
        String(route.originCode || "") + "-" + String(route.destCode || "");
      var group = byKey[groupKey];
      if (!group) {
        group = {
          key: groupKey,
          originName: route.originName || route.originCode || "未知",
          destName: route.destName || route.destCode || "未知",
          latestAt: 0,
          entries: [],
        };
        byKey[groupKey] = group;
        groups.push(group);
      }

      var updatedAt = isFiniteNumber(route.updatedAt) ? route.updatedAt : 0;
      if (updatedAt > group.latestAt) group.latestAt = updatedAt;

      group.entries.push({ storageKey: storageKey, route: route });
    });

    groups.forEach(function (group) {
      group.entries.sort(function (a, b) {
        var da = String(a.route.departDate || "");
        var db = String(b.route.departDate || "");
        if (da !== db) return da < db ? -1 : 1;

        var ua = isFiniteNumber(a.route.updatedAt) ? a.route.updatedAt : 0;
        var ub = isFiniteNumber(b.route.updatedAt) ? b.route.updatedAt : 0;
        return ub - ua;
      });

      // 同一航线同一天如果存在多条记录（不同舱位），标题带上舱位才区分得开。
      var countByDate = Object.create(null);
      group.entries.forEach(function (entry) {
        var date = String(entry.route.departDate || "");
        countByDate[date] = (countByDate[date] || 0) + 1;
      });
      group.entries.forEach(function (entry) {
        entry.showCabin =
          countByDate[String(entry.route.departDate || "")] > 1;
      });
    });

    groups.sort(function (a, b) {
      return b.latestAt - a.latestAt;
    });

    return groups;
  }

  function buildHeader() {
    var header = el("header", "popup-header");
    var title = el("h1", "popup-title", "航班价格记录簿");
    header.appendChild(title);
    // 通用入口放在头部常驻，有记录时不用滚到列表底部才能找到。
    header.appendChild(buildCtripLink("header-link"));
    return header;
  }

  function buildFooter() {
    return el("footer", "popup-footer", "数据仅保存在本机浏览器");
  }

  function buildSettings() {
    var row = el("div", "settings-row");
    var label = el("label", "setting-label");
    var input = document.createElement("input");
    input.type = "checkbox";
    input.className = "setting-checkbox";
    input.setAttribute("data-setting", "auto-collect");
    input.checked = autoCollectEnabled;
    input.addEventListener("change", function () {
      autoCollectEnabled = input.checked;
      saveSettings({ autoCollect: autoCollectEnabled });
    });
    label.appendChild(input);
    label.appendChild(document.createTextNode("自动采集全部航班"));
    row.appendChild(label);
    return row;
  }

  function exportData() {
    var payload = {
      app: "flight-price-log",
      version: 2,
      exportedAt: Date.now(),
      routes: currentRoutes,
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download =
      "flight-prices-" + new Date().toISOString().slice(0, 10) + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function handleImportFile(event) {
    var file = event.target.files && event.target.files[0];
    if (!file) return;

    var reader = new FileReader();
    reader.onload = function () {
      var parsed;
      try {
        parsed = JSON.parse(String(reader.result));
      } catch (error) {
        showNotice("导入失败：备份文件不是有效的 JSON");
        return;
      }

      var validated = CtripBackup.validateBackup(parsed);
      if (!validated.ok) {
        showNotice("导入失败：" + validated.error);
        return;
      }

      // 合并交给后台队列执行，避免与快照写入交错覆盖。
      chrome.runtime
        .sendMessage({ type: "IMPORT_ROUTES", routes: validated.routes })
        .then(function (response) {
          if (!response || response.ok !== true) {
            throw new Error(
              response && response.error ? response.error : "导入失败"
            );
          }
          render(response.routes || {});
          var imported =
            typeof response.imported === "number"
              ? response.imported
              : Object.keys(validated.routes).length;
          var parts = ["已导入 " + imported + " 条航线"];
          if (response.dropped) {
            parts.push(
              "另有 " + response.dropped + " 条因超过 100 条上限被淘汰"
            );
          }
          if (response.compacted) {
            parts.push("存储空间不足，已进一步压缩");
          }
          if (validated.skipped) {
            parts.push("跳过 " + validated.skipped + " 条不完整的航线");
          }
          if (validated.skippedSeries) {
            parts.push("跳过 " + validated.skippedSeries + " 条价格序列");
          }
          showNotice(parts.join("，"));
        })
        .catch(function (error) {
          showNotice(
            "导入失败：" +
              (error && error.message ? error.message : "请稍后重试")
          );
        });
    };
    reader.onerror = function () {
      showNotice("读取备份文件失败");
    };
    reader.readAsText(file);
    event.target.value = "";
  }

  function buildDashboardLink() {
    var link = el("a", "button panel-button", "打开完整面板");
    link.setAttribute("href", "../dashboard/dashboard.html");
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    link.setAttribute("data-action", "open-dashboard");
    return link;
  }

  function buildDataActions() {
    var row = el("div", "data-actions");

    var exportButton = el("button", "button data-button", "导出数据");
    exportButton.type = "button";
    exportButton.setAttribute("data-action", "export");
    exportButton.addEventListener("click", exportData);
    row.appendChild(exportButton);

    var importButton = el("button", "button data-button", "导入数据");
    importButton.type = "button";
    importButton.setAttribute("data-action", "import");
    var fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "application/json,.json";
    fileInput.className = "import-input";
    fileInput.setAttribute("data-action", "import-file");
    fileInput.hidden = true;
    fileInput.addEventListener("change", handleImportFile);
    importButton.addEventListener("click", function () {
      fileInput.click();
    });
    row.appendChild(importButton);
    row.appendChild(fileInput);

    return row;
  }

  async function saveSettings(patch, selection) {
    try {
      // 先读最新设置再合并，只按航线组写回本次改动的选择，避免覆盖另一页面刚做的其它组选择。
      var data = await chrome.storage.local.get(SETTINGS_KEY);
      var current = data && data[SETTINGS_KEY] ? data[SETTINGS_KEY] : {};
      var next = Object.assign({}, current, patch);
      if (selection && typeof selection.groupKey === "string") {
        next.selectedFlights = CtripFlight.mergeSelectedFlights(
          current.selectedFlights,
          selection.groupKey,
          selection.list
        );
        selectedFlights = next.selectedFlights;
      }
      var payload = {};
      payload[SETTINGS_KEY] = next;
      await chrome.storage.local.set(payload);
    } catch (error) {
      showNotice(
        "设置保存失败：" +
          (error && error.message ? error.message : "请稍后重试")
      );
    }
  }

  // 空状态使用的携程入口链接。
  function buildCtripLink(className) {
    var link = el("a", className, "前往携程航班列表");
    link.setAttribute("href", CTRIP_URL);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    return link;
  }

  // 直达这条记录对应的携程列表页；地址在采集时已保存，含航线、日期和舱位。
  function buildRequeryLink(route, label) {
    var url =
      typeof route.url === "string" && route.url.indexOf(CTRIP_URL) === 0
        ? route.url
        : CTRIP_URL;
    var link = el("a", "requery-link", "再查一次");
    link.setAttribute("href", url);
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    link.setAttribute("data-action", "requery");
    link.setAttribute(
      "aria-label",
      "再查一次：" + (label || formatDateLabel(route.departDate))
    );
    return link;
  }

  function buildEmptyView() {
    var view = el("div", "empty-view");
    view.appendChild(el("p", "empty-state", EMPTY_TEXT));
    return view;
  }

  function buildFlightRow(flight, pickKey, isSelected) {
    var data = flight && typeof flight === "object" ? flight : {};
    var row = el("li", "flight-row");
    var identity = CtripFlight.flightIdentity(data);
    if (isSelected) row.classList.add("is-selected");

    var main = el("div", "flight-main");
    var codeWrap = el("span", "flight-code-wrap");
    codeWrap.appendChild(el("span", "flight-code", safeText(data.no)));
    var pick = el(
      "button",
      "flight-pick" + (isSelected ? " is-selected" : ""),
      isSelected ? "已选合适" : "设为合适"
    );
    pick.type = "button";
    pick.setAttribute("data-action", "toggle-pick");
    pick.setAttribute("data-pick-key", pickKey);
    pick.setAttribute("data-pick-id", identity);
    pick.setAttribute("aria-pressed", isSelected ? "true" : "false");
    pick.setAttribute(
      "aria-label",
      (isSelected ? "取消合适航班：" : "设为合适航班：") + safeText(data.no)
    );
    pick.addEventListener("click", function () {
      toggleSelected(pickKey, identity);
    });
    codeWrap.appendChild(pick);
    main.appendChild(codeWrap);
    main.appendChild(
      el(
        "span",
        "flight-time",
        safeText(data.departTime) + " → " + safeText(data.arriveTime)
      )
    );
    row.appendChild(main);

    var sub = el("div", "flight-sub");
    var subParts = [];
    var airline = safeText(data.airline);
    if (airline !== "—") subParts.push(airline);
    subParts.push(transfersLabel(data.transfers));
    sub.appendChild(el("span", "flight-meta", subParts.join(" · ")));

    var right = el("span", "flight-right");
    right.appendChild(
      el(
        "span",
        "flight-duration",
        CtripFormat.formatDuration(data.departTime, data.arriveTime)
      )
    );
    right.appendChild(el("span", "flight-price", formatPrice(data.price)));
    sub.appendChild(right);
    row.appendChild(sub);

    return row;
  }

  function buildSelectedFlights(rows) {
    var list = el("ul", "selected-flight-list");
    rows.forEach(function (item) {
      var row = el("li", "selected-flight");
      var main = el("div", "selected-flight-main");
      var codeWrap = el("span", "flight-code-wrap");
      codeWrap.appendChild(el("span", "flight-code", safeText(item.no)));
      var unpick = el("button", "flight-pick is-selected", "取消");
      unpick.type = "button";
      unpick.setAttribute("data-action", "toggle-pick");
      unpick.setAttribute("data-pick-key", item.pickKey);
      unpick.setAttribute("data-pick-id", item.identity);
      unpick.setAttribute("aria-pressed", "true");
      unpick.setAttribute("aria-label", "取消合适航班：" + safeText(item.no));
      unpick.addEventListener("click", function () {
        toggleSelected(item.pickKey, item.identity);
      });
      codeWrap.appendChild(unpick);
      main.appendChild(codeWrap);
      main.appendChild(
        el(
          "span",
          "flight-time",
          safeText(item.departTime) + " → " + safeText(item.arriveTime)
        )
      );
      row.appendChild(main);

      var sub = el("div", "flight-sub");
      var parts = [];
      var airline = safeText(item.airline);
      if (airline !== "—") parts.push(airline);
      parts.push(transfersLabel(item.transfers));
      parts.push(CtripFormat.formatDuration(item.departTime, item.arriveTime));
      sub.appendChild(
        el("span", "selected-flight-meta" + (item.missing ? " is-missing" : ""), parts.join(" · "))
      );
      var right = el("span", "flight-right");
      if (item.delta) {
        right.appendChild(
          el("span", "delta " + item.deltaClass, item.delta)
        );
      }
      right.appendChild(
        el(
          "span",
          "flight-price" + (item.missing ? " is-missing" : ""),
          item.missing ? "本次未出现" : formatPrice(item.price)
        )
      );
      sub.appendChild(right);
      row.appendChild(sub);
      list.appendChild(row);
    });
    return list;
  }

  function buildFlightTable(latest, storageKey, pickKey) {
    var wrap = el("div", "flight-list-wrap");
    var list = el("ul", "flight-list");

    var allFlights =
      latest && Array.isArray(latest.flights)
        ? latest.flights.filter(function (flight) {
            return !!flight && typeof flight === "object";
          })
        : [];
    var saved = flightSortState[storageKey] || {};
    var sortMode =
      saved.mode === "duration" || saved.mode === "depart" ? saved.mode : "price";
    var sortDirection = saved.direction === "desc" ? "desc" : "asc";
    var expanded = !!flightListExpanded[storageKey];
    var toggle = null;
    var sortButtons = {};
    var sortLabels = {};
    SORT_MODES.forEach(function (mode) {
      sortLabels[mode.key] = mode.label;
    });
    var chosen = Array.isArray(selectedFlights[pickKey])
      ? selectedFlights[pickKey]
      : [];

    function compareFlights(a, b) {
      var primary = 0;
      if (sortMode === "duration") {
        primary =
          CtripFormat.durationMinutes(a.departTime, a.arriveTime) -
          CtripFormat.durationMinutes(b.departTime, b.arriveTime);
      } else if (sortMode === "depart") {
        primary =
          CtripFormat.clockMinutes(a.departTime) -
          CtripFormat.clockMinutes(b.departTime);
      } else {
        primary =
          (isFiniteNumber(a.price) ? a.price : Infinity) -
          (isFiniteNumber(b.price) ? b.price : Infinity);
      }
      if (primary !== 0) {
        return sortDirection === "desc" ? -primary : primary;
      }

      var pa = isFiniteNumber(a.price) ? a.price : Infinity;
      var pb = isFiniteNumber(b.price) ? b.price : Infinity;
      if (pa !== pb) return pa - pb;

      var xa = CtripFormat.clockMinutes(a.departTime);
      var xb = CtripFormat.clockMinutes(b.departTime);
      if (xa !== xb) return xa - xb;
      return String(a.no || "").localeCompare(String(b.no || ""));
    }

    function sortedFlights() {
      return allFlights.slice().sort(compareFlights);
    }

    function renderRows() {
      list.textContent = "";
      var sorted = sortedFlights();
      var visible = expanded ? sorted : sorted.slice(0, FLIGHT_LIMIT);

      if (visible.length === 0) {
        list.appendChild(el("li", "flight-empty", "暂无航班明细"));
        return;
      }

      visible.forEach(function (flight) {
        var identity = CtripFlight.flightIdentity(flight);
        list.appendChild(
          buildFlightRow(flight, pickKey, chosen.indexOf(identity) !== -1)
        );
      });
    }

    function saveSortState() {
      flightSortState[storageKey] = {
        mode: sortMode,
        direction: sortDirection,
      };
    }

    function updateSortUI() {
      Object.keys(sortButtons).forEach(function (key) {
        var active = key === sortMode;
        var label = sortLabels[key] || key;
        var arrow = sortDirection === "desc" ? " ↓" : " ↑";
        sortButtons[key].classList.toggle("is-active", active);
        sortButtons[key].setAttribute("aria-pressed", active ? "true" : "false");
        sortButtons[key].textContent = active ? label + arrow : label;
        sortButtons[key].setAttribute(
          "aria-label",
          active
            ? label +
                (sortDirection === "desc"
                  ? "，当前降序，点击切换为升序"
                  : "，当前升序，点击切换为降序")
            : "按" + label + "排序"
        );
      });
    }

    function setSort(mode) {
      sortMode = mode;
      saveSortState();
      updateSortUI();
      renderRows();
    }

    function toggleDirection() {
      sortDirection = sortDirection === "desc" ? "asc" : "desc";
      saveSortState();
      updateSortUI();
      renderRows();
    }

    if (allFlights.length > 1) {
      var sortBar = el("div", "flight-sort");
      sortBar.appendChild(el("span", "flight-sort-label", "航班排序"));
      SORT_MODES.forEach(function (mode) {
        var button = el("button", "sort-button", mode.label);
        button.type = "button";
        button.setAttribute("data-sort", mode.key);
        button.setAttribute(
          "aria-pressed",
          mode.key === sortMode ? "true" : "false"
        );
        if (mode.key === sortMode) button.classList.add("is-active");
        button.addEventListener("click", function () {
          if (sortMode === mode.key) {
            toggleDirection();
          } else {
            setSort(mode.key);
          }
        });
        sortButtons[mode.key] = button;
        sortBar.appendChild(button);
      });

      updateSortUI();
      wrap.appendChild(sortBar);
    }

    if (allFlights.length > FLIGHT_LIMIT) {
      toggle = el("button", "flight-table-toggle");
      toggle.type = "button";
      toggle.setAttribute("data-action", "show-all-flights");
      toggle.textContent = expanded
        ? "收起"
        : "显示全部 " + allFlights.length + " 条";
      toggle.addEventListener("click", function () {
        expanded = !expanded;
        if (expanded) {
          flightListExpanded[storageKey] = true;
        } else {
          delete flightListExpanded[storageKey];
        }
        renderRows();
        toggle.textContent = expanded
          ? "收起"
          : "显示全部 " + allFlights.length + " 条";
      });
    }

    renderRows();
    wrap.appendChild(list);
    if (toggle) wrap.appendChild(toggle);
    return wrap;
  }

  function buildDetails(latest, detailsId, storageKey, pickKey, isExpanded) {
    var details = el("div", "details");
    details.id = detailsId;
    details.hidden = !isExpanded;

    details.appendChild(el("div", "details-title", "航班明细"));
    details.appendChild(buildFlightTable(latest, storageKey, pickKey));
    return details;
  }

  function buildRouteCard(storageKey, route, index, showCabin) {
    var card = el("article", "route-card");
    if (typeof route.key === "string") card.setAttribute("data-key", route.key);

    var latest = getLatest(route);
    var pickKey = selectionKey(route);
    var picked = pickedFlightRows(route);
    var hasPicked = picked.length > 0;
    if (hasPicked) card.classList.add("has-selected");

    var title = formatDateLabel(route.departDate);
    if (showCabin) {
      title += " · " + CtripFormat.formatCabin(route.cabin || "");
    }

    var head = el("div", "route-head");
    var titleRow = el("div", "route-title-row");
    titleRow.appendChild(el("h3", "route-title", title));
    titleRow.appendChild(buildRequeryLink(route, title));
    head.appendChild(titleRow);

    if (hasPicked) {
      head.appendChild(buildSelectedFlights(picked));
    } else {
      var prompt = el(
        "p",
        "pick-prompt",
        "在「航班明细」里把合适的航班设为「合适」，这里会持续显示它的价格和变化。"
      );
      head.appendChild(prompt);
    }
    head.appendChild(
      el("p", "last-seen", "最近记录 " + formatTimestamp(latest.t))
    );
    card.appendChild(head);

    var actions = el("div", "card-actions");
    if (!hasPicked) {
      var sparkline = el("span", "sparkline");
      sparkline.appendChild(CtripChart.buildSparkline(getHistory(route)));
      actions.appendChild(sparkline);
    }

    var detailsId = "route-details-" + index;
    var isExpanded = !!expandedKeys[storageKey];
    var expandButton = el(
      "button",
      "button button-expand",
      isExpanded ? "收起详情" : "展开详情"
    );
    expandButton.setAttribute("type", "button");
    expandButton.setAttribute("data-action", "expand");
    expandButton.setAttribute(
      "aria-expanded",
      isExpanded ? "true" : "false"
    );
    expandButton.setAttribute("aria-controls", detailsId);
    actions.appendChild(expandButton);

    var deleteButton = el("button", "button button-danger", "删除");
    deleteButton.setAttribute("type", "button");
    deleteButton.setAttribute("data-action", "delete");
    deleteButton.setAttribute("data-delete-key", storageKey);
    deleteButton.addEventListener("click", function () {
      handleDeleteClick(storageKey, deleteButton);
    });
    actions.appendChild(deleteButton);
    card.appendChild(actions);

    var details = buildDetails(latest, detailsId, storageKey, pickKey, isExpanded);
    expandButton.addEventListener("click", function () {
      var willShow = details.hidden;
      details.hidden = !willShow;
      expandedKeys[storageKey] = willShow;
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

  // 重渲染会替换按钮，但用户已经点过一次「删除」的确认意图要保留：
  // 重建后按 pendingDeleteKey 让新按钮继续显示「确认删除」，直到超时或删除完成。
  function reapplyDeleteConfirm(scope) {
    if (!pendingDeleteKey || !scope) return;
    var key = pendingDeleteKey;
    var button = scope.querySelector('[data-delete-key="' + key + '"]');
    if (!button) {
      resetDeleteConfirm();
      return;
    }
    pendingDeleteButton = button;
    button.textContent = "确认删除";
    button.classList.add("is-confirming");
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

    try {
      // 删除交给后台队列执行，和快照写入串行，避免墓碑被旧快照覆盖。
      var response = await chrome.runtime.sendMessage({
        type: "DELETE_ROUTE",
        key: key,
      });
      if (!response || response.ok !== true) {
        throw new Error(
          response && response.error ? response.error : "删除失败"
        );
      }
      render(response.routes || {});
    } catch (error) {
      showNotice(
        "删除失败：" + (error && error.message ? error.message : "请稍后重试")
      );
    }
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
      // 清空同样走后台队列，保证与正在写入的快照互不覆盖。
      var response = await chrome.runtime.sendMessage({ type: "CLEAR_ALL" });
      if (!response || response.ok !== true) {
        throw new Error(
          response && response.error ? response.error : "清空失败"
        );
      }
      render({});
    } catch (error) {
      showNotice(
        "清空失败：" + (error && error.message ? error.message : "请稍后重试")
      );
    }
  }

  // 重渲染会替换 DOM；记住稳定控件的焦点，渲染后放回去。
  // 合适航班按钮可能同时出现在卡片顶部和明细行里，用「区域 + 行/卡片」限定到同一位置。
  function captureFocusSelector() {
    var active = document.activeElement;
    if (!active || !active.getAttribute) return null;

    var setting = active.getAttribute("data-setting");
    if (setting) return '[data-setting="' + setting + '"]';

    var action = active.getAttribute("data-action");
    if (action === "toggle-pick") {
      var pickId = cssEscape(active.getAttribute("data-pick-id") || "");
      var card = active.closest ? active.closest(".route-card") : null;
      var cardKey = card ? cssEscape(card.getAttribute("data-key") || "") : "";
      var prefix = cardKey ? '.route-card[data-key="' + cardKey + '"] ' : "";
      if (active.closest && active.closest(".selected-flight")) {
        return (
          prefix +
          '.selected-flight [data-action="toggle-pick"][data-pick-id="' +
          pickId +
          '"]'
        );
      }
      return (
        prefix +
        '.flight-row [data-action="toggle-pick"][data-pick-id="' +
        pickId +
        '"]'
      );
    }
    if (
      action === "export" ||
      action === "import" ||
      action === "import-file" ||
      action === "clear" ||
      action === "open-dashboard"
    ) {
      return '[data-action="' + action + '"]';
    }
    return null;
  }

  function cssEscape(value) {
    if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") {
      return CSS.escape(value);
    }
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function restoreFocus(selector) {
    if (!selector) return;
    var node = app.querySelector(selector);
    if (node && typeof node.focus === "function") {
      node.focus({ preventScroll: true });
    }
  }

  function render(routes) {
    var focusSelector = captureFocusSelector();
    var savedScrollTop = app.scrollTop;
    var safeRoutes =
      routes && typeof routes === "object" ? routes : {};

    // 二次确认不随整页重渲染丢失：只有目标航线已经不存在时才真正取消。
    // 采集进行时后台会频繁写入，无条件重置会让删除/清空在确认窗口内被静默取消。
    resetClearConfirm();
    if (pendingDeleteKey && !safeRoutes[pendingDeleteKey]) {
      resetDeleteConfirm();
    }

    currentRoutes = safeRoutes;

    // 清理已删除航线的展开状态与排序选择，避免状态表无限增长。
    Object.keys(expandedKeys).forEach(function (key) {
      if (!safeRoutes[key]) delete expandedKeys[key];
    });
    Object.keys(flightSortState).forEach(function (key) {
      if (!safeRoutes[key]) delete flightSortState[key];
    });
    Object.keys(flightListExpanded).forEach(function (key) {
      if (!safeRoutes[key]) delete flightListExpanded[key];
    });

    app.textContent = "";
    app.appendChild(buildHeader());

    var groups = buildRouteGroups(safeRoutes);

    if (groups.length === 0) {
      app.appendChild(buildEmptyView());
    } else {
      var list = el("main", "route-list");
      var cardIndex = 0;
      groups.forEach(function (group) {
        var section = el("section", "route-group");
        section.setAttribute("data-group", group.key);
        section.appendChild(
          el(
            "h2",
            "route-group-title",
            group.originName + " → " + group.destName
          )
        );
        group.entries.forEach(function (entry) {
          section.appendChild(
            buildRouteCard(
              entry.storageKey,
              entry.route,
              cardIndex,
              entry.showCabin
            )
          );
          cardIndex += 1;
        });
        list.appendChild(section);
      });
      app.appendChild(list);
    }

    app.appendChild(buildSettings());
    app.appendChild(buildDashboardLink());
    app.appendChild(buildDataActions());
    if (groups.length !== 0) {
      app.appendChild(buildClearButton());
    }

    app.appendChild(buildFooter());
    if (pendingDeleteKey) reapplyDeleteConfirm(app);
    // 采集期间会反复重渲染；恢复滚动位置，避免把正在浏览的用户拉回顶部。
    if (savedScrollTop > 0) {
      app.scrollTop = Math.min(savedScrollTop, app.scrollHeight - app.clientHeight);
    }
    restoreFocus(focusSelector);
  }

  // 轻量提示：保留当前界面，只在操作区上方短暂显示一条消息。
  var noticeTimer = null;

  function showNotice(message) {
    var current = app.querySelector(".notice");
    if (current) current.remove();

    var node = el("p", "notice", message);
    node.setAttribute("role", "status");
    var anchor = app.querySelector(".data-actions");
    app.insertBefore(node, anchor || null);

    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () {
      noticeTimer = null;
      if (node.parentNode) node.remove();
    }, 6000);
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
    // 先订阅再读取：读取完成前的存储变化不会丢；初始化完成前收到的新值先记下，
    // 等设置读完再一次性渲染，避免用默认开关状态覆盖真实设置。
    var initialized = false;
    var latestRoutes = null;
    var settingsFromChange = null;

    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName && areaName !== "local") return;

      if (changes && changes[ROUTES_KEY]) {
        latestRoutes = changes[ROUTES_KEY].newValue || {};
        if (initialized) render(latestRoutes);
      }

      if (changes && changes[SETTINGS_KEY]) {
        var next = changes[SETTINGS_KEY].newValue || {};
        settingsFromChange = next;
        autoCollectEnabled = next.autoCollect !== false;
        selectedFlights = CtripFlight.normalizeSelectedFlights(
          next.selectedFlights
        );
        if (initialized) render(currentRoutes);
      }
    });

    var data = await chrome.storage.local.get([ROUTES_KEY, SETTINGS_KEY]);
    var settings = settingsFromChange || (data && data[SETTINGS_KEY]) || {};
    autoCollectEnabled = settings.autoCollect !== false;
    selectedFlights = CtripFlight.normalizeSelectedFlights(
      settings.selectedFlights
    );

    initialized = true;
    render(
      latestRoutes || (data && data[ROUTES_KEY] ? data[ROUTES_KEY] : {})
    );
  }

  globalThis.__popupReady = init().catch(showError);
})();
