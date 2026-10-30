"use strict";

importScripts("shared/merge.js");

var STORAGE_KEY = "ctripRoutes";
var DELETED_KEY = "ctripDeleted";
var CLEARED_KEY = "ctripClearedAt";
var CTRIP_URL_PREFIX = "https://flights.ctrip.com/";

var queue = Promise.resolve();

function isCtripUrl(url) {
  return typeof url === "string" && url.indexOf(CTRIP_URL_PREFIX) === 0;
}

function errorMessage(error) {
  if (error && typeof error.message === "string") return error.message;
  return String(error);
}

function respond(sendResponse, response) {
  try {
    sendResponse(response);
  } catch (error) {
    // 消息端口可能已关闭（如页面已跳转），忽略即可。
  }
}

async function record(snapshot, pageStartedAt) {
  try {
    const data = await chrome.storage.local.get([
      STORAGE_KEY,
      DELETED_KEY,
      CLEARED_KEY,
    ]);
    const key = CtripStore.routeKey(snapshot);
    const deleted = data[DELETED_KEY] || {};

    if (
      CtripStore.shouldIgnoreSnapshot(
        pageStartedAt,
        key,
        data[CLEARED_KEY],
        deleted[key]
      )
    ) {
      return { ok: true, result: "ignored" };
    }

    const merged = CtripStore.mergeSnapshot(
      data[STORAGE_KEY],
      snapshot,
      Date.now()
    );

    if (!merged.ok) {
      return { ok: false, error: merged.error };
    }

    // 新页面可以合法地重新记录被删除的航线；清掉它的墓碑。
    const nextDeleted = {};
    Object.keys(deleted).forEach(function (routeKey) {
      if (routeKey !== key) nextDeleted[routeKey] = deleted[routeKey];
    });

    await chrome.storage.local.set({
      [STORAGE_KEY]: merged.routes,
      [DELETED_KEY]: nextDeleted,
    });
    return { ok: true, result: merged.result };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (!message || message.type !== "RECORD_SNAPSHOT") {
    return false;
  }

  // url 缺失时接受，避免因权限差异误拒。
  const tabUrl = sender.tab && sender.tab.url;
  if (tabUrl && !isCtripUrl(tabUrl)) {
    return false;
  }

  const run = function () {
    return record(message.payload, message.pageStartedAt);
  };

  // 用同一个任务作为成功/失败回调，保证一次失败不会卡死后续消息。
  const task = queue.then(run, run);
  queue = task;

  task.then(
    function (result) {
      respond(sendResponse, result);
    },
    function (error) {
      respond(sendResponse, { ok: false, error: errorMessage(error) });
    }
  );

  return true;
});
