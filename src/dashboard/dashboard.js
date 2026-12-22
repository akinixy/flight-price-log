(function () {
  "use strict";

  var ROUTES_KEY = "ctripRoutes";
  var SETTINGS_KEY = "ctripSettings";
  var MAX_MATRIX_ROWS = 30;
  var MAX_HISTORY_ROWS = 80;

  var format = window.CtripFormat;
  var model = window.CtripModel;
  var chart = window.CtripChart;

  var refs = {
    summary: document.getElementById("summary"),
    groupSelect: document.getElementById("groupSelect"),
    dateHint: document.getElementById("dateHint"),
    dateOverview: document.getElementById("dateOverview"),
    trendBody: document.getElementById("trendBody"),
    matrix: document.getElementById("matrix"),
    refreshButton: document.getElementById("refreshButton"),
    exportReportButton: document.getElementById("exportReportButton"),
    exportDataButton: document.getElementById("exportDataButton"),
    importDataButton: document.getElementById("importDataButton"),
    importDataFile: document.getElementById("importDataFile"),
  };

  var routes = {};
  var selectedFlights = {};
  var groups = [];
  var currentGroupKey = null;
  var currentDate = null;
  var currentSeriesId = null;
  // 趋势选择器的筛选词和列表滚动位置，重渲染后恢复。
  var trendFilterQuery = "";
  var trendListScrollTop = 0;
  // 矩阵是否展开到全部行：按航线组记住展开状态，未展开过的组默认显示 30 行。
  var matrixExpanded = Object.create(null);

  // 矩阵排序：与弹窗「航班明细」一致，按价格 / 用时 / 起飞，可切换升降序。
  var MATRIX_SORTS = [
    { key: "price", label: "价格" },
    { key: "duration", label: "用时" },
    { key: "depart", label: "起飞" },
  ];
  var matrixSort = { mode: "price", direction: "asc" };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clear(node) {
    if (node) node.textContent = "";
  }

  function price(value) {
    return typeof value === "number" && isFinite(value)
      ? format.formatPrice(value)
      : "—";
  }

  function deltaText(value) {
    if (typeof value !== "number" || !isFinite(value)) return "";
    return format.formatDelta(value, 0);
  }

  function deltaClass(value) {
    if (typeof value !== "number" || !isFinite(value)) return "";
    if (value > 0) return "delta-up";
    if (value < 0) return "delta-down";
    return "delta-flat";
  }

  function dateText(value) {
    return typeof value === "string" && value
      ? format.formatDateLabel(value)
      : "—";
  }

  function timeText(value) {
    return typeof value === "number" && isFinite(value)
      ? format.formatTimestamp(value)
      : "—";
  }

  function groupLabel(group) {
    return (
      (group.originName || group.originCode) +
      " → " +
      (group.destName || group.destCode) +
      " · " +
      format.formatCabin(group.cabin)
    );
  }

  function selectedGroup() {
    for (var i = 0; i < groups.length; i += 1) {
      if (groups[i].key === currentGroupKey) return groups[i];
    }
    return null;
  }

  function selectedIdentities(group) {
    if (!group) return [];
    var list = selectedFlights[group.key];
    return Array.isArray(list) ? list : [];
  }

  function flightLabel(item) {
    return (
      (item.no || "航班") +
      (item.departTime ? " " + item.departTime + "→" + item.arriveTime : "")
    );
  }

  function toggleSelected(identity) {
    var group = selectedGroup();
    if (!group || !identity) return;
    var next = Object.assign({}, selectedFlights);
    var list = Array.isArray(next[group.key]) ? next[group.key].slice() : [];
    var index = list.indexOf(identity);
    if (index === -1) list.push(identity);
    else list.splice(index, 1);
    if (list.length) next[group.key] = list;
    else delete next[group.key];
    selectedFlights = next;
    saveSelectedFlights(group.key, list);
    renderGroupViews();
  }

  function saveSelectedFlights(groupKey, list) {
    chrome.storage.local
      .get(SETTINGS_KEY)
      .then(function (data) {
        var current = data && data[SETTINGS_KEY] ? data[SETTINGS_KEY] : {};
        var payload = {};
        payload[SETTINGS_KEY] = Object.assign({}, current, {
          selectedFlights: CtripFlight.mergeSelectedFlights(
            current.selectedFlights,
            groupKey,
            list
          ),
        });
        return chrome.storage.local.set(payload);
      })
      .catch(function (error) {
        renderError(
          error && error.message ? error.message : "保存关注航班失败"
        );
      });
  }

  function selectedDateEntry(group) {
    if (!group) return null;
    for (var i = 0; i < group.dates.length; i += 1) {
      if (group.dates[i].date === currentDate) return group.dates[i];
    }
    return group.dates[0] || null;
  }

  function renderSummary(overview) {
    clear(refs.summary);
    var cards = [
      { label: "价格记录", value: overview.routeCount, note: "有价格记录的日期" },
      { label: "航线组", value: overview.groupCount, note: "按出发地/目的地/舱位分组" },
      { label: "追踪航班", value: overview.flightCount, note: "已形成价格序列的航班" },
      { label: "价格样本", value: overview.sampleCount, note: "每班最近 240 个点" },
      {
        label: "最近记录",
        value: overview.latestUpdatedAt
          ? format.formatTimestamp(overview.latestUpdatedAt)
          : "—",
        note: "本机时间",
      },
      {
        label: "存储估算",
        value: overview.estimatedBytes
          ? Math.max(1, Math.round(overview.estimatedBytes / 1024)) + " KB"
          : "0 KB",
        note: "大致占用，非精确值",
      },
    ];

    cards.forEach(function (card) {
      var box = el("div", "summary-card");
      box.appendChild(el("p", "summary-label", card.label));
      box.appendChild(el("p", "summary-value", String(card.value)));
      box.appendChild(el("p", "summary-note", card.note));
      refs.summary.appendChild(box);
    });
  }

  function renderGroupSelect() {
    clear(refs.groupSelect);
    if (!groups.length) {
      refs.groupSelect.disabled = true;
      refs.groupSelect.appendChild(el("option", "", "暂无航线"));
      return;
    }
    refs.groupSelect.disabled = false;
    groups.forEach(function (group) {
      var option = document.createElement("option");
      option.value = group.key;
      option.textContent = groupLabel(group);
      refs.groupSelect.appendChild(option);
    });
    refs.groupSelect.value = currentGroupKey;
  }

  function renderDateOverview(group) {
    clear(refs.dateOverview);
    if (!group) {
      refs.dateOverview.appendChild(el("div", "empty-panel", "暂无航线数据"));
      return;
    }

    var picks = model.selectedFlightComparison(group, selectedFlights);
    var hasPicks = picks.flights.length > 0;

    refs.dateHint.textContent = hasPicks
      ? "已关注 " + picks.flights.length + " 班航班 · " +
        (picks.matchedDates
          ? picks.matchedDates + " 个日期有它的价格"
          : "当前日期还没有它的价格")
      : "还没有关注航班 · 在「航班 × 日期」里点「关注」";

    if (!hasPicks) {
      var promptWrap = el("div", "pick-prompt-box");
      promptWrap.appendChild(
        el(
          "p",
          "pick-prompt",
          "在下方「航班 × 日期」或展开弹窗的航班明细里点「关注」，这里会对比它在不同日期的价格。"
        )
      );
      refs.dateOverview.appendChild(promptWrap);
    }

    var wrap = el("div", "date-overview");
    group.dates.forEach(function (entry) {
      var active = entry.date === currentDate;
      var card = el(
        "button",
        "date-card" + (active ? " is-active" : "")
      );
      card.type = "button";
      card.setAttribute("data-card-date", entry.date);
      card.setAttribute("aria-pressed", active ? "true" : "false");

      var top = el("div", "date-card-top");
      top.appendChild(el("span", "date-card-date", dateText(entry.date)));

      var pickRow = hasPicks
        ? picks.rows.filter(function (row) {
            return row.date === entry.date;
          })[0] || null
        : null;

      if (hasPicks && pickRow && pickRow.count) {
        var pickBox = el("span", "date-card-picks");
        picks.flights.forEach(function (item) {
          var value = pickRow.prices[item.identity];
          var line = el("span", "date-card-pick");
          line.appendChild(el("span", "date-card-pick-no", item.no || "航班"));
          line.appendChild(
            el(
              "span",
              "date-card-pick-price" + (value === null ? " is-missing" : ""),
              value === null ? "无" : price(value)
            )
          );
          pickBox.appendChild(line);
        });
        top.appendChild(pickBox);
      } else if (hasPicks) {
        top.appendChild(el("span", "date-card-price is-missing", "—"));
      } else {
        top.appendChild(el("span", "date-card-price", price(entry.currentPrice)));
      }
      card.appendChild(top);

      var meta = el("div", "date-card-meta");
      if (hasPicks) {
        if (pickRow && pickRow.count) {
          meta.appendChild(
            el("span", "", "关注航班合计 " + price(pickRow.total))
          );
        } else {
          meta.appendChild(el("span", "is-missing", "关注航班本次未出现"));
        }
        meta.appendChild(el("span", "", "记录 " + entry.flightCount + " 班"));
      } else {
        meta.appendChild(el("span", "", "记录 " + entry.flightCount + " 班"));
        if (entry.seriesCount) {
          meta.appendChild(el("span", "", entry.seriesCount + " 个航班序列"));
        }
        if (entry.updatedAt !== null) {
          meta.appendChild(el("span", "", "最近记录 " + timeText(entry.updatedAt)));
        }
      }
      card.appendChild(meta);

      card.addEventListener("click", function () {
        currentDate = entry.date;
        currentSeriesId = null;
        trendFilterQuery = "";
        renderGroupViews();
      });
      wrap.appendChild(card);
    });

    refs.dateOverview.appendChild(wrap);
  }

  function selectFlight(date, identity) {
    currentDate = date;
    currentSeriesId = identity;
    trendFilterQuery = "";
    renderGroupViews();
  }

  // 点矩阵日期列头：切到该日期并按这一列价格排序；再点当前列头切换升降序。
  function handleMatrixDateClick(date) {
    if (date === currentDate) {
      if (matrixSort.mode === "price") {
        matrixSort.direction =
          matrixSort.direction === "desc" ? "asc" : "desc";
      } else {
        matrixSort.mode = "price";
        matrixSort.direction = "asc";
      }
    } else {
      currentDate = date;
      currentSeriesId = null;
      trendFilterQuery = "";
      if (matrixSort.mode !== "price") {
        matrixSort.mode = "price";
        matrixSort.direction = "asc";
      }
    }
    renderGroupViews();
  }

  // 矩阵排序按钮：点击已选排序切换方向，点其它排序切换依据。
  function buildMatrixSortBar() {
    var bar = el("div", "matrix-sort");
    bar.appendChild(el("span", "matrix-sort-label", "排序"));
    MATRIX_SORTS.forEach(function (sort) {
      var active = sort.key === matrixSort.mode;
      var arrow = matrixSort.direction === "desc" ? " ↓" : " ↑";
      var button = el(
        "button",
        "sort-button" + (active ? " is-active" : ""),
        active ? sort.label + arrow : sort.label
      );
      button.type = "button";
      button.setAttribute("data-sort", sort.key);
      button.setAttribute("aria-pressed", active ? "true" : "false");
      button.setAttribute(
        "aria-label",
        active
          ? sort.label +
              (matrixSort.direction === "desc"
                ? "，当前降序，点击切换为升序"
                : "，当前升序，点击切换为降序")
          : "按" + sort.label + "排序"
      );
      button.addEventListener("click", function () {
        if (matrixSort.mode === sort.key) {
          matrixSort.direction =
            matrixSort.direction === "desc" ? "asc" : "desc";
        } else {
          matrixSort.mode = sort.key;
          matrixSort.direction = "asc";
        }
        renderMatrix(selectedGroup());
        // 排序条会被整块重建，把焦点放回刚点击的排序按钮，避免键盘操作丢失焦点。
        var activeButton = refs.matrix.querySelector(
          '.matrix-sort .sort-button[data-sort="' + sort.key + '"]'
        );
        if (activeButton && typeof activeButton.focus === "function") {
          activeButton.focus({ preventScroll: true });
        }
      });
      bar.appendChild(button);
    });
    if (matrixSort.mode === "price") {
      bar.appendChild(
        el(
          "span",
          "matrix-sort-note",
          "价格按 " + dateText(currentDate) + " 这一列排序 · 点其他日期列头可切换"
        )
      );
    } else {
      bar.appendChild(
        el(
          "span",
          "matrix-sort-note",
          "点日期列头可按该列价格排序"
        )
      );
    }
    return bar;
  }

  function renderMatrix(group) {
    clear(refs.matrix);
    if (!group) {
      refs.matrix.appendChild(el("div", "empty-panel", "暂无航班数据"));
      return;
    }

    var expanded = !!matrixExpanded[group.key];
    var matrix = model.buildMatrix(group, {
      maxRows: expanded ? 0 : MAX_MATRIX_ROWS,
      sortBy: matrixSort.mode,
      direction: matrixSort.direction,
      sortDate: currentDate,
      keepIdentities: selectedIdentities(group),
    });
    if (!matrix.rows.length) {
      refs.matrix.appendChild(el("div", "empty-panel", "暂无当前航班价格"));
      return;
    }

    var chosen = selectedIdentities(group);
    var picks = model.selectedFlightComparison(group, selectedFlights);
    var hasPicks = picks.flights.length > 0;
    if (hasPicks) {
      var pickBar = el("div", "selected-bar");
      pickBar.appendChild(el("span", "selected-bar-label", "关注航班"));
      picks.flights.forEach(function (item) {
        var chip = el("span", "selected-chip");
        chip.appendChild(el("span", "", flightLabel(item)));
        var remove = el("button", "selected-chip-remove", "取消");
        remove.type = "button";
        remove.setAttribute("data-action", "toggle-pick");
        remove.setAttribute("data-pick-id", item.identity);
        remove.setAttribute("aria-label", "取消关注航班：" + (item.no || "航班"));
        remove.addEventListener("click", function () {
          toggleSelected(item.identity);
        });
        chip.appendChild(remove);
        pickBar.appendChild(chip);
      });
      refs.matrix.appendChild(pickBar);
    }

    refs.matrix.appendChild(buildMatrixSortBar());

    var wrap = el("div", "matrix-wrap");
    var table = el("table", "matrix-table");
    var thead = document.createElement("thead");
    var headRow = document.createElement("tr");
    var flightHead = document.createElement("th");
    flightHead.textContent = "航班";
    headRow.appendChild(flightHead);
    matrix.dates.forEach(function (date) {
      var th = document.createElement("th");
      var isActive = date.date === currentDate;
      th.className = "is-clickable" + (isActive ? " is-sorted" : "");
      th.setAttribute("data-matrix-date", date.date);
      th.setAttribute("role", "button");
      th.setAttribute("tabindex", "0");
      th.appendChild(document.createTextNode(dateText(date.date)));
      var arrowText = "";
      if (isActive && matrixSort.mode === "price") {
        arrowText = matrixSort.direction === "desc" ? " ↓" : " ↑";
      } else if (!isActive) {
        arrowText = " ⇅";
      }
      if (arrowText) {
        var arrow = el("span", "matrix-sort-arrow", arrowText);
        arrow.setAttribute("aria-hidden", "true");
        th.appendChild(arrow);
      }
      if (isActive && matrixSort.mode === "price") {
        th.setAttribute(
          "aria-sort",
          matrixSort.direction === "desc" ? "descending" : "ascending"
        );
      }
      th.setAttribute(
        "title",
        isActive
          ? matrixSort.mode === "price"
            ? "当前按 " +
              dateText(date.date) +
              " 这一列价格排序，点击切换" +
              (matrixSort.direction === "desc" ? "升序" : "降序")
            : "点此按 " + dateText(date.date) + " 这一列价格排序"
          : "按 " + dateText(date.date) + " 这一列价格排序"
      );
      th.setAttribute(
        "aria-label",
        isActive && matrixSort.mode === "price"
          ? dateText(date.date) +
              "，当前按这一列价格" +
              (matrixSort.direction === "desc" ? "降序" : "升序") +
              "，点击切换方向"
          : "按 " + dateText(date.date) + " 这一列价格排序"
      );
      th.addEventListener("click", function () {
        handleMatrixDateClick(date.date);
      });
      th.addEventListener("keydown", function (event) {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        handleMatrixDateClick(date.date);
      });
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    var tbody = document.createElement("tbody");
    matrix.rows.forEach(function (row) {
      var tr = document.createElement("tr");
      if (chosen.indexOf(row.identity) !== -1) tr.className = "is-selected-row";
      var flightCell = document.createElement("td");
      var flightBox = el("div", "matrix-flight");
      var nameRow = el("div", "matrix-flight-head");
      var name = document.createElement("strong");
      name.textContent = row.no || "—";
      nameRow.appendChild(name);
      var isChosen = chosen.indexOf(row.identity) !== -1;
      var pick = el(
        "button",
        "matrix-pick" + (isChosen ? " is-selected" : ""),
        isChosen ? "已关注" : "关注"
      );
      pick.type = "button";
      pick.setAttribute("data-action", "toggle-pick");
      pick.setAttribute("data-pick-id", row.identity);
      pick.setAttribute("aria-pressed", isChosen ? "true" : "false");
      pick.setAttribute(
        "aria-label",
        (isChosen ? "取消关注航班：" : "关注航班：") + (row.no || "航班")
      );
      pick.addEventListener("click", function (event) {
        if (event && typeof event.stopPropagation === "function") {
          event.stopPropagation();
        }
        toggleSelected(row.identity);
      });
      nameRow.appendChild(pick);
      flightBox.appendChild(nameRow);
      flightBox.appendChild(
        el(
          "span",
          "",
          (row.airline || "") +
            (row.departTime ? " · " + row.departTime + "→" + row.arriveTime : "")
        )
      );
      flightCell.appendChild(flightBox);
      flightCell.addEventListener("click", function () {
        for (var i = 0; i < matrix.dates.length; i += 1) {
          if (row.prices[matrix.dates[i].date] !== undefined) {
            selectFlight(matrix.dates[i].date, row.identity);
            return;
          }
        }
      });
      tr.appendChild(flightCell);

      matrix.dates.forEach(function (date) {
        var td = document.createElement("td");
        if (date.date === currentDate) td.className = "is-sorted-col";
        var value = row.prices[date.date];
        if (value === undefined) {
          td.className = (td.className ? td.className + " " : "") + "matrix-missing";
          td.textContent = "—";
        } else {
          var button = el("button", "matrix-price matrix-price-button", price(value));
          button.type = "button";
          button.setAttribute("data-price-date", date.date);
          button.setAttribute("data-price-id", row.identity);
          button.addEventListener("click", function () {
            selectFlight(date.date, row.identity);
          });
          td.appendChild(button);
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    refs.matrix.appendChild(wrap);

    if (matrix.totalRows > MAX_MATRIX_ROWS) {
      var toggle = el(
        "button",
        "matrix-toggle",
        expanded ? "收起" : "显示全部 " + matrix.totalRows + " 行"
      );
      toggle.type = "button";
      toggle.setAttribute("data-action", "toggle-matrix-rows");
      toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
      toggle.addEventListener("click", function () {
        if (expanded) {
          delete matrixExpanded[group.key];
        } else {
          matrixExpanded[group.key] = true;
        }
        renderMatrix(group);
        var nextToggle = refs.matrix.querySelector(
          '.matrix-toggle[data-action="toggle-matrix-rows"]'
        );
        if (nextToggle && typeof nextToggle.focus === "function") {
          nextToggle.focus({ preventScroll: true });
        }
      });
      refs.matrix.appendChild(toggle);
    }
  }

  // 趋势区选择器：按日期分组列出全部航班，点击即可切换，支持按航班号/航司/时间筛选。
  function buildTrendPicker(seriesList, seriesEntry, chosen) {
    var wrap = el("div", "trend-picker");
    var head = el("div", "trend-picker-head");
    head.appendChild(el("span", "trend-picker-label", "选择航班"));
    head.appendChild(
      el("span", "trend-picker-count", seriesList.length + " 班")
    );
    wrap.appendChild(head);

    if (!seriesList.length) {
      wrap.appendChild(
        el("div", "trend-picker-empty", "暂无每班历史")
      );
      return wrap;
    }

    var filterInput = document.createElement("input");
    filterInput.type = "search";
    filterInput.className = "trend-picker-filter";
    filterInput.placeholder = "筛选航班号、航司或时间";
    filterInput.setAttribute("aria-label", "筛选航班");
    filterInput.setAttribute("data-series-filter", "");
    filterInput.value = trendFilterQuery;
    wrap.appendChild(filterInput);

    var list = el("div", "trend-flight-list");
    list.setAttribute("aria-label", "选择要查看趋势的航班");
    wrap.appendChild(list);

    var emptyFilter = el("div", "trend-picker-empty", "没有匹配的航班");
    emptyFilter.hidden = true;
    wrap.appendChild(emptyFilter);

    // 当前选中日期的分组置顶，其他日期按升序；筛选后只保留有匹配的日期分组。
    var dates = [];
    seriesList.forEach(function (entry) {
      if (dates.indexOf(entry.date) === -1) dates.push(entry.date);
    });
    if (currentDate && dates.indexOf(currentDate) !== -1) {
      dates = [currentDate].concat(
        dates.filter(function (date) {
          return date !== currentDate;
        })
      );
    }

    function renderOptions(keyword) {
      clear(list);
      var query = String(keyword || "").trim().toLowerCase();
      var shown = 0;

      dates.forEach(function (date) {
        var dateEntries = seriesList.filter(function (entry) {
          if (entry.date !== date) return false;
          if (!query) return true;
          var haystack = [
            entry.no || "",
            entry.airline || "",
            entry.departTime || "",
            entry.arriveTime || "",
          ]
            .join(" ")
            .toLowerCase();
          return haystack.indexOf(query) !== -1;
        });
        if (!dateEntries.length) return;

        var group = el("div", "trend-date-group");
        group.setAttribute("data-series-date", date);
        var groupTitle = el("div", "trend-date-group-title");
        groupTitle.appendChild(
          el("span", "trend-date-group-label", dateText(date))
        );
        if (date === currentDate) {
          groupTitle.appendChild(
            el("span", "trend-date-group-current", "当前日期")
          );
        }
        group.appendChild(groupTitle);
        var rowsBox = el("div", "trend-flight-rows");
        rowsBox.setAttribute("role", "listbox");
        rowsBox.setAttribute("aria-label", dateText(date) + " 的航班");
        group.appendChild(rowsBox);
        list.appendChild(group);

        dateEntries.forEach(function (entry) {
          shown += 1;
          var active = !!seriesEntry &&
            seriesEntry.identity === entry.identity &&
            seriesEntry.date === entry.date;
          var isChosen = chosen.indexOf(entry.identity) !== -1;
          var row = el(
            "button",
            "trend-flight-row" + (active ? " is-active" : "")
          );
          row.type = "button";
          row.setAttribute("role", "option");
          row.setAttribute("aria-selected", active ? "true" : "false");
          row.setAttribute("data-series-id", entry.identity);
          row.setAttribute("data-series-date", entry.date);

          var main = el("span", "trend-flight-main");
          main.appendChild(el("strong", "trend-flight-no", entry.no || "航班"));
          if (isChosen) {
            main.appendChild(el("span", "trend-flight-picked", "已关注"));
          }
          main.appendChild(
            el(
              "span",
              "trend-flight-time",
              entry.departTime
                ? entry.departTime + " → " + entry.arriveTime
                : "—"
            )
          );
          row.appendChild(main);

          var sub = el("span", "trend-flight-sub");
          sub.appendChild(
            el("span", "trend-flight-airline", entry.airline || "")
          );
          sub.appendChild(
            el(
              "span",
              "trend-flight-price",
              entry.stats && typeof entry.stats.current === "number"
                ? price(entry.stats.current)
                : "—"
            )
          );
          row.appendChild(sub);

          row.addEventListener("click", function () {
            var dateChanged = entry.date !== currentDate;
            currentSeriesId = entry.identity;
            currentDate = entry.date;
            if (dateChanged) {
              trendFilterQuery = "";
              renderGroupViews();
              return;
            }
            // 同一日期内只重绘趋势区，避免切换航班时整页重建、筛选框和焦点闪烁。
            renderTrend(selectedGroup());
            var activeRow = refs.trendBody.querySelector(
              '.trend-flight-row[data-series-id="' +
                cssEscape(entry.identity) +
                '"][data-series-date="' +
                cssEscape(entry.date) +
                '"]'
            );
            if (activeRow && typeof activeRow.focus === "function") {
              activeRow.focus({ preventScroll: true });
            }
          });
          rowsBox.appendChild(row);
        });
      });

      emptyFilter.hidden = shown > 0;
    }

    filterInput.addEventListener("input", function () {
      trendFilterQuery = filterInput.value;
      renderOptions(trendFilterQuery);
    });
    renderOptions(trendFilterQuery);
    list.scrollTop = trendListScrollTop;
    list.addEventListener("scroll", function () {
      trendListScrollTop = list.scrollTop;
    });

    return wrap;
  }

  function buildTrendStats(stats) {
    var wrap = el("div", "trend-stats");
    [
      ["当前", stats.current],
      ["最低", stats.min],
      ["最高", stats.max],
      ["累计变化", stats.change],
    ].forEach(function (item) {
      var box = el("div", "trend-stat");
      box.appendChild(el("span", "", item[0]));
      if (item[0] === "累计变化") {
        var strong = el("strong", deltaClass(item[1]), deltaText(item[1]) || "—");
        box.appendChild(strong);
      } else {
        box.appendChild(el("strong", "", price(item[1])));
      }
      wrap.appendChild(box);
    });
    return wrap;
  }

  function buildHistoryTable(points) {
    var wrap = el("div", "table-wrap");
    var table = el("table", "data-table");
    var thead = document.createElement("thead");
    var head = document.createElement("tr");
    ["时间", "价格", "较上次"].forEach(function (label, index) {
      var th = document.createElement("th");
      th.textContent = label;
      if (index > 0) th.className = "numeric";
      head.appendChild(th);
    });
    thead.appendChild(head);
    table.appendChild(thead);

    var tbody = document.createElement("tbody");
    var list = points.slice(-MAX_HISTORY_ROWS).reverse();
    list.forEach(function (point, index) {
      var previous =
        index + 1 < list.length ? list[index + 1].minPrice : null;
      var tr = document.createElement("tr");
      var time = document.createElement("td");
      time.textContent = format.formatTimestamp(point.t);
      tr.appendChild(time);
      var p = document.createElement("td");
      p.className = "numeric";
      p.textContent = price(point.minPrice);
      tr.appendChild(p);
      var change = document.createElement("td");
      change.className = "numeric " + deltaClass(
        previous === null ? null : point.minPrice - previous
      );
      change.textContent =
        previous === null ? "—" : deltaText(point.minPrice - previous);
      tr.appendChild(change);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderTrend(group) {
    clear(refs.trendBody);
    if (!group) {
      refs.trendBody.appendChild(el("div", "empty-panel", "暂无航班数据"));
      return;
    }

    var seriesList = model.buildSeriesList(group);
    var chosen = selectedIdentities(group);
    var seriesEntry = null;
    if (currentSeriesId) {
      for (var i = 0; i < seriesList.length; i += 1) {
        if (
          seriesList[i].identity === currentSeriesId &&
          seriesList[i].date === currentDate
        ) {
          seriesEntry = seriesList[i];
          break;
        }
      }
      if (!seriesEntry) currentSeriesId = null;
    }

    if (!seriesEntry) {
      // 优先显示当前日期里用户关注的航班；没有关注时再按起飞时间取第一个。
      var dateSeries = seriesList.filter(function (entry) {
        return entry.date === currentDate;
      });
      dateSeries.sort(function (a, b) {
        var aChosen = chosen.indexOf(a.identity) !== -1 ? 0 : 1;
        var bChosen = chosen.indexOf(b.identity) !== -1 ? 0 : 1;
        if (aChosen !== bChosen) return aChosen - bChosen;
        // 没有关注航班时按起飞时间取第一班，不再围绕最低价选默认航班。
        var aDepart = format.clockMinutes(a.departTime);
        var bDepart = format.clockMinutes(b.departTime);
        if (aDepart !== bDepart) return aDepart - bDepart;
        var aPrice =
          a.stats && typeof a.stats.current === "number"
            ? a.stats.current
            : Infinity;
        var bPrice =
          b.stats && typeof b.stats.current === "number"
            ? b.stats.current
            : Infinity;
        return aPrice - bPrice;
      });
      seriesEntry = dateSeries[0] || null;
    }

    if (seriesList.length) {
      refs.trendBody.appendChild(
        buildTrendPicker(seriesList, seriesEntry, chosen)
      );
    }

    var currentEntry = selectedDateEntry(group);
    var routeEntry = currentEntry;
    var points = [];
    var stats = null;
    var note = "";

    if (seriesEntry) {
      points = model.decodeSamples(seriesEntry.series);
      stats = seriesEntry.stats;
    } else if (routeEntry && routeEntry.route.history) {
      points = routeEntry.route.history
        .filter(function (point) {
          return point && typeof point.minPrice === "number";
        })
        .map(function (point) {
          return { t: point.t, minPrice: point.minPrice };
        });
      stats = {
        current: routeEntry.currentPrice,
        min: routeEntry.historyMin,
        max: points.length
          ? Math.max.apply(null, points.map(function (point) { return point.minPrice; }))
          : null,
        change: routeEntry.delta,
      };
      note =
        "这个日期还没有每班价格历史，当前显示航线价格曲线；再打开一次航班页后会开始记录每班价格。";
    }

    if (note) {
      refs.trendBody.appendChild(el("div", "empty-panel", note));
    }

    if (!points.length) {
      refs.trendBody.appendChild(
        el("div", "empty-panel", "还没有价格样本，打开携程航班列表页并等待采集即可。")
      );
      return;
    }

    if (!stats) {
      stats = { current: null, min: null, max: null, change: null };
    }
    refs.trendBody.appendChild(buildTrendStats(stats));
    var chartBox = el("div", "trend-chart");
    refs.trendBody.appendChild(chartBox);
    var width = Math.max(320, refs.trendBody.clientWidth || 720);
    chartBox.appendChild(chart.buildLineChart(points, width - 4, 220));
    refs.trendBody.appendChild(buildHistoryTable(points));
  }

  // 每次切换都会重建控件；记住当前焦点，渲染后放回对应的新节点。
  function cssEscape(value) {
    if (typeof CSS !== "undefined" && CSS && typeof CSS.escape === "function") {
      return CSS.escape(value);
    }
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function captureFocus() {
    var active = document.activeElement;
    if (!active || !active.getAttribute) return null;

    var pickId = active.getAttribute("data-pick-id");
    if (pickId) {
      return '[data-action="toggle-pick"][data-pick-id="' + cssEscape(pickId) + '"]';
    }

    var headDate = active.getAttribute("data-matrix-date");
    if (headDate) return '[data-matrix-date="' + cssEscape(headDate) + '"]';

    var cardDate = active.getAttribute("data-card-date");
    if (cardDate) return '[data-card-date="' + cssEscape(cardDate) + '"]';

    if (active.hasAttribute("data-series-filter")) {
      return "[data-series-filter]";
    }

    var sortKey = active.getAttribute("data-sort");
    if (sortKey) {
      return '.matrix-sort .sort-button[data-sort="' + cssEscape(sortKey) + '"]';
    }

    if (active.getAttribute("data-action") === "toggle-matrix-rows") {
      return '.matrix-toggle[data-action="toggle-matrix-rows"]';
    }

    var seriesId = active.getAttribute("data-series-id");
    if (seriesId) {
      return (
        '.trend-flight-row[data-series-id="' +
        cssEscape(seriesId) +
        '"][data-series-date="' +
        cssEscape(active.getAttribute("data-series-date") || "") +
        '"]'
      );
    }

    var priceDate = active.getAttribute("data-price-date");
    var priceId = active.getAttribute("data-price-id");
    if (priceDate && priceId) {
      return (
        '[data-price-date="' +
        cssEscape(priceDate) +
        '"][data-price-id="' +
        cssEscape(priceId) +
        '"]'
      );
    }
    return null;
  }

  function restoreFocus(selector) {
    if (!selector) return;
    var node = document.querySelector(selector);
    if (node && typeof node.focus === "function") {
      // 避免把页面滚回控件所在位置，打断用户正在看的内容。
      node.focus({ preventScroll: true });
    }
  }

  function renderGroupViews() {
    var focusSelector = captureFocus();
    var group = selectedGroup();
    if (!group) {
      refs.dateHint.textContent = "";
      clear(refs.dateOverview);
      refs.dateOverview.appendChild(el("div", "empty-panel", "暂无航线数据"));
      clear(refs.trendBody);
      refs.trendBody.appendChild(el("div", "empty-panel", "暂无航班数据"));
      clear(refs.matrix);
      refs.matrix.appendChild(el("div", "empty-panel", "暂无航班数据"));
      restoreFocus(focusSelector);
      return;
    }

    if (!currentDate) currentDate = group.dates[0] ? group.dates[0].date : null;
    var foundDate = false;
    for (var i = 0; i < group.dates.length; i += 1) {
      if (group.dates[i].date === currentDate) foundDate = true;
    }
    if (!foundDate) currentDate = group.dates[0] ? group.dates[0].date : null;

    renderDateOverview(group);
    renderMatrix(group);
    renderTrend(group);
    restoreFocus(focusSelector);
  }

  function renderAll() {
    groups = model.buildGroups(routes);
    // 清理已删除航线组的矩阵展开状态，避免状态表无限增长。
    Object.keys(matrixExpanded).forEach(function (key) {
      var exists = false;
      for (var i = 0; i < groups.length; i += 1) {
        if (groups[i].key === key) exists = true;
      }
      if (!exists) delete matrixExpanded[key];
    });
    if (refs.exportReportButton) {
      refs.exportReportButton.disabled = !groups.length;
    }
    if (!groups.length) {
      currentGroupKey = null;
      currentDate = null;
      currentSeriesId = null;
    } else {
      var found = false;
      for (var i = 0; i < groups.length; i += 1) {
        if (groups[i].key === currentGroupKey) found = true;
      }
      if (!found) {
        currentGroupKey = groups[0].key;
        currentDate = groups[0].dates[0] ? groups[0].dates[0].date : null;
        currentSeriesId = null;
      }
    }

    renderSummary(model.buildOverview(routes));
    renderGroupSelect();
    renderGroupViews();
  }

  function renderError(message) {
    clear(refs.summary);
    clear(refs.dateOverview);
    clear(refs.trendBody);
    clear(refs.matrix);
    var box = el("div", "empty-panel", "加载数据失败：" + message);
    refs.dateOverview.appendChild(box);
  }

  function load() {
    return chrome.storage.local
      .get([ROUTES_KEY, SETTINGS_KEY])
      .then(function (data) {
        routes =
          data && data[ROUTES_KEY] && typeof data[ROUTES_KEY] === "object"
            ? data[ROUTES_KEY]
            : {};
        var settings = data && data[SETTINGS_KEY] ? data[SETTINGS_KEY] : {};
        selectedFlights = CtripFlight.normalizeSelectedFlights(
          settings.selectedFlights
        );
        renderAll();
      });
  }

  refs.groupSelect.addEventListener("change", function () {
    currentGroupKey = refs.groupSelect.value;
    currentDate = null;
    currentSeriesId = null;
    trendFilterQuery = "";
    trendListScrollTop = 0;
    renderGroupViews();
  });

  function exportReport() {
    if (!window.CtripReport || !window.CtripReport.buildReport) return;
    var html = window.CtripReport.buildReport(routes, { now: Date.now() });
    var blob = new Blob([html], { type: "text/html;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download =
      "flight-price-report-" + new Date().toISOString().slice(0, 10) + ".html";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  if (refs.exportReportButton) {
    refs.exportReportButton.addEventListener("click", exportReport);
  }

  // 数据备份从弹窗移到仪表盘：导出全部记录为 JSON，导入时由后台队列合并。
  function exportData() {
    var payload = {
      app: "flight-price-log",
      version: 2,
      exportedAt: Date.now(),
      routes: routes,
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

  function showNotice(message) {
    var current = document.querySelector(".dashboard-notice");
    if (current) current.remove();

    var node = el("p", "dashboard-notice", message);
    node.setAttribute("role", "status");
    var anchor = document.querySelector(".dashboard-main");
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(node, anchor);
    }
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(function () {
      noticeTimer = null;
      if (node.parentNode) node.remove();
    }, 6000);
  }

  var noticeTimer = null;

  function reloadRoutes(nextRoutes) {
    routes =
      nextRoutes && typeof nextRoutes === "object" ? nextRoutes : {};
    renderAll();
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
          reloadRoutes(response.routes || {});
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

  if (refs.exportDataButton) {
    refs.exportDataButton.addEventListener("click", exportData);
  }
  if (refs.importDataButton && refs.importDataFile) {
    refs.importDataButton.addEventListener("click", function () {
      refs.importDataFile.click();
    });
    refs.importDataFile.addEventListener("change", handleImportFile);
  }

  refs.refreshButton.addEventListener("click", function () {
    load().catch(function (error) {
      renderError(error && error.message ? error.message : String(error));
    });
  });

  if (chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName && areaName !== "local") return;
      if (changes && changes[ROUTES_KEY]) {
        routes = changes[ROUTES_KEY].newValue || {};
        renderAll();
      }
      if (changes && changes[SETTINGS_KEY]) {
        var settings = changes[SETTINGS_KEY].newValue || {};
        selectedFlights = CtripFlight.normalizeSelectedFlights(
          settings.selectedFlights
        );
        renderAll();
      }
    });
  }

  globalThis.__dashboardReady = load().catch(function (error) {
    renderError(error && error.message ? error.message : String(error));
  });
})();
