(function (root, factory) {
  "use strict";

  var api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CtripFormat = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var CABIN_LABELS = {
    y_s_c_f: "全部舱位",
    y: "经济舱",
    s: "超级经济舱",
    c: "公务舱",
    f: "头等舱",
  };

  function pad2(value) {
    return value < 10 ? "0" + value : String(value);
  }

  function formatPrice(n) {
    return "¥" + n;
  }

  function formatDateLabel(iso, now) {
    if (now === undefined) now = new Date();

    var parts = iso.split("-");
    // 用拆分后的数字构造本地 Date，避免 new Date(iso) 按 UTC 解析造成时区偏移。
    var date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    var label = date.getMonth() + 1 + "月" + date.getDate() + "日";

    if (date.getFullYear() !== now.getFullYear()) {
      return date.getFullYear() + "年" + label;
    }
    return label;
  }

  function formatTimestamp(epoch, now) {
    if (now === undefined) now = new Date();

    var date = new Date(epoch);
    var label =
      date.getMonth() + 1 + "月" + date.getDate() + "日 " +
      pad2(date.getHours()) + ":" + pad2(date.getMinutes());

    if (date.getFullYear() !== now.getFullYear()) {
      return date.getFullYear() + "年" + label;
    }
    return label;
  }

  function formatCabin(cabin) {
    return Object.prototype.hasOwnProperty.call(CABIN_LABELS, cabin)
      ? CABIN_LABELS[cabin]
      : cabin;
  }

  function formatDelta(current, previous) {
    if (previous === null || previous === undefined) return "";

    var diff = current - previous;
    if (diff > 0) return "+¥" + Math.abs(diff);
    if (diff < 0) return "-¥" + Math.abs(diff);
    return "持平";
  }

  return {
    formatPrice: formatPrice,
    formatDateLabel: formatDateLabel,
    formatTimestamp: formatTimestamp,
    formatCabin: formatCabin,
    formatDelta: formatDelta,
  };
});
