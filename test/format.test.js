"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const CtripFormat = require("../src/shared/format.js");

const NOW = new Date(2026, 9, 27, 18, 0);

test("formatPrice 输出人民币价格", () => {
  assert.equal(CtripFormat.formatPrice(520), "¥520");
  assert.equal(CtripFormat.formatPrice(0), "¥0");
  assert.equal(CtripFormat.formatPrice(1234), "¥1234");
});

test("formatDateLabel 同年只显示月日", () => {
  assert.equal(CtripFormat.formatDateLabel("2026-11-12", new Date(2026, 9, 27)), "11月12日");
});

test("formatDateLabel 跨年显示年份", () => {
  assert.equal(CtripFormat.formatDateLabel("2027-01-05", new Date(2026, 9, 27)), "2027年1月5日");
});

test("formatTimestamp 同年显示月日时分", () => {
  const epoch = new Date(2026, 9, 27, 14, 30).getTime();
  assert.equal(CtripFormat.formatTimestamp(epoch, NOW), "10月27日 14:30");
});

test("formatTimestamp 分钟补零", () => {
  const epoch = new Date(2026, 9, 5, 9, 5).getTime();
  assert.equal(CtripFormat.formatTimestamp(epoch, NOW), "10月5日 09:05");
});

test("formatTimestamp 跨年显示年份", () => {
  const epoch = new Date(2025, 11, 31, 23, 5).getTime();
  assert.equal(CtripFormat.formatTimestamp(epoch, NOW), "2025年12月31日 23:05");
});

test("formatCabin 映射舱位名称", () => {
  assert.equal(CtripFormat.formatCabin("y_s_c_f"), "全部舱位");
  assert.equal(CtripFormat.formatCabin("y"), "经济舱");
  assert.equal(CtripFormat.formatCabin("s"), "超级经济舱");
  assert.equal(CtripFormat.formatCabin("c"), "公务舱");
  assert.equal(CtripFormat.formatCabin("f"), "头等舱");
});

test("formatCabin 未知值原样返回", () => {
  assert.equal(CtripFormat.formatCabin("unknown"), "unknown");
});

test("formatDelta 涨跌与持平", () => {
  assert.equal(CtripFormat.formatDelta(520, 500), "+¥20");
  assert.equal(CtripFormat.formatDelta(480, 500), "-¥20");
  assert.equal(CtripFormat.formatDelta(500, 500), "持平");
});

test("formatDelta 无历史价格返回空字符串", () => {
  assert.equal(CtripFormat.formatDelta(520, null), "");
  assert.equal(CtripFormat.formatDelta(520, undefined), "");
});
