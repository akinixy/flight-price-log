(function () {
  "use strict";

  var HOSTNAME = "flights.ctrip.com";
  var LIST_PATH_PREFIX = "/online/list/";
  var SCRIPT_MARKER = "GlobalSearchCriteria";
  var LOG_PREFIX = "[航班价格记录]";

  var DEBOUNCE_MS = 2000;
  var URL_POLL_MS = 1000;
  // 单步最长等待；正常情况下由内容变化事件提前结束。
  var AUTOSCROLL_STEP_TIMEOUT_MS = 2500;
  var AUTOSCROLL_MAX_ROUNDS = 60;
  var AUTOSCROLL_IDLE_ROUNDS = 2;

  var lastUrl = typeof location !== "undefined" ? location.href : "";
  // 页面停留期间已经见过的航班；滚动分批渲染时只增不减。
  var accumulated = null;
  // 最近一次成功保存的快照，用于判断是否有新数据。
  var lastSaved = null;
  var scriptTexts = null;
  var observer = null;
  var debounceTimer = null;
  var urlTimer = null;
  var autoscrollRunning = false;
  var autoCollected = false;
  var loggedReasons = Object.create(null);

  // 控制台同一种原因只提示一次，避免 DOM 频繁变化时刷屏。
  function logOnce(reason, message) {
    if (loggedReasons[reason]) return;
    loggedReasons[reason] = true;
    console.log(LOG_PREFIX + " " + message);
  }

  // 内容脚本处于隔离世界，读不到页面 window 变量，只能读取 <script> 文本。
  function scanScriptTexts() {
    var nodes = document.querySelectorAll("script");
    var texts = [];

    for (var i = 0; i < nodes.length; i += 1) {
      var text = nodes[i].textContent || "";
      if (text.indexOf(SCRIPT_MARKER) !== -1) texts.push(text);
    }

    return texts;
  }

  function getScriptTexts() {
    if (scriptTexts === null) {
      scriptTexts = scanScriptTexts();
    }
    return scriptTexts;
  }

  // 返回 chrome.runtime.sendMessage 的结果 Promise；传输失败时解析为 null。
  function send(snapshot) {
    var result;
    try {
      result = chrome.runtime.sendMessage({
        type: "RECORD_SNAPSHOT",
        payload: snapshot,
      });
    } catch (error) {
      // 扩展被重载后内容脚本上下文失效，忽略即可。
      return Promise.resolve(null);
    }

    return Promise.resolve(result).catch(function () {
      return null;
    });
  }

  function stopObservation() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }

    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  // 每次 DOM 变化都重置 2 秒防抖，等页面渲染稳定后再解析。
  function scheduleEvaluate() {
    if (!observer) return;

    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () {
      debounceTimer = null;
      evaluate()
        .catch(function () {})
        .then(function () {
          // 首批航班出现后主动滚动一次，把懒加载的后续航班也触发出来。
          if (lastSaved) return autoCollectAll();
          return null;
        })
        .catch(function () {});
    }, DEBOUNCE_MS);
  }

  function startObservation() {
    if (observer) return;
    if (!document.documentElement) return;

    observer = new MutationObserver(scheduleEvaluate);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  // 把当前 DOM 与已见航班合并；不发送，只更新内存并返回是否有变化。
  function mergeCurrent() {
    var result;
    try {
      result = window.CtripParser.extractSnapshot({
        doc: document,
        url: location.href,
        scriptTexts: getScriptTexts(),
      });
    } catch (error) {
      return false;
    }

    if (!result || !result.ok) return false;

    var merged = CtripParser.mergeSnapshots(accumulated, result.snapshot);
    if (CtripParser.isSameSnapshot(accumulated, merged)) return false;

    accumulated = merged;
    return true;
  }

  // 把已合并的结果发给后台；只有确实变化且保存成功才更新 lastSaved。
  function flush() {
    if (!accumulated) return Promise.resolve();
    if (lastSaved && CtripParser.isSameSnapshot(lastSaved, accumulated)) {
      return Promise.resolve();
    }

    var snapshot = accumulated;
    return send(snapshot).then(function (response) {
      if (response && response.ok === true) {
        lastSaved = snapshot;
        return;
      }

      var detail =
        response && response.error ? String(response.error) : "消息发送失败";
      logOnce(
        "send:" + detail,
        "保存失败（" + detail + "），等待页面更新后重试。"
      );
    });
  }

  // 解析当前页面；必要时立即保存（用户主动浏览时用）。
  function evaluate() {
    var changed = mergeCurrent();
    if (!changed) return Promise.resolve();
    return flush();
  }

  // 主动滚动列表，触发携程的分批渲染；滚动期间只合并到内存，结束后统一发送一次。
  function autoCollectAll() {
    if (autoscrollRunning || autoCollected) return Promise.resolve();
    if (!window.CtripAutoScroll) return Promise.resolve();

    var list = document.querySelector(".flight-list.root-flights");
    if (!list) return Promise.resolve();

    autoscrollRunning = true;
    autoCollected = true;
    var target = CtripAutoScroll.findScrollTarget(list);
    console.log(
      LOG_PREFIX + " 自动滚动采集开始，容器：" + CtripAutoScroll.describeTarget(target)
    );

    return CtripAutoScroll.collect({
      target: target,
      listNode: list,
      count: function () {
        return document.querySelectorAll(".flight-list.root-flights .flight-item")
          .length;
      },
      stepTimeoutMs: AUTOSCROLL_STEP_TIMEOUT_MS,
      maxRounds: AUTOSCROLL_MAX_ROUNDS,
      idleRounds: AUTOSCROLL_IDLE_ROUNDS,
      shouldStop: function () {
        return location.href !== lastUrl;
      },
      onBatch: function () {
        // 只更新内存，避免每批都写一次存储；后台 30 分钟节流下这些写入本就会互相覆盖。
        if (mergeCurrent()) {
          console.log(
            LOG_PREFIX + " 已合并航班 " + accumulated.flights.length + " 条"
          );
        }
      },
    })
      .then(function (summary) {
        autoscrollRunning = false;
        console.log(
          LOG_PREFIX +
            " 自动滚动采集结束：" +
            JSON.stringify(summary) +
            "，已记录航班 " +
            (accumulated ? accumulated.flights.length : 0) +
            " 条"
        );
        return flush();
      })
      .catch(function (error) {
        autoscrollRunning = false;
        console.log(LOG_PREFIX + " 自动滚动采集中断：" + String(error));
        return flush();
      });
  }

  function reset() {
    accumulated = null;
    lastSaved = null;
    scriptTexts = null;
    autoCollected = false;
    stopObservation();
    startObservation();
  }

  // SPA 切换日期/舱位时 URL 会变，重新开始一轮采集；轮询本身始终保留。
  function watchUrl() {
    if (urlTimer !== null) clearInterval(urlTimer);

    urlTimer = setInterval(function () {
      if (location.href === lastUrl) return;
      lastUrl = location.href;
      reset();
    }, URL_POLL_MS);
  }

  function init() {
    if (location.hostname !== HOSTNAME) return;
    if (!location.pathname.startsWith(LIST_PATH_PREFIX)) return;

    lastUrl = location.href;
    startObservation();
    watchUrl();
  }

  init();
})();
