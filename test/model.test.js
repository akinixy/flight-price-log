"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const model = require("../src/shared/model.js");

const KEY_A = "oneway:SHA-PEK:2026-11-18:y_s_c_f";
const KEY_B = "oneway:SHA-PEK:2026-11-19:y_s_c_f";
const KEY_C = "oneway:SHA-PEK:2026-11-18:c_f";

function series(no, depart, arrive, samples) {
  return {
    no,
    airline: "东方航空",
    departTime: depart,
    arriveTime: arrive,
    transfers: 0,
    firstSeenAt: samples[0][0],
    lastSeenAt: samples[samples.length - 1][0],
    latestPrice: samples[samples.length - 1][1],
    samples,
  };
}

function route(overrides) {
  return Object.assign(
    {
      originCode: "SHA",
      originName: "上海",
      destCode: "PEK",
      destName: "北京",
      departDate: "2026-11-18",
      cabin: "y_s_c_f",
      updatedAt: 1000,
      latest: {
        t: 1000,
        minPrice: 680,
        minFlightNo: "MU5101",
        flights: [
          {
            no: "MU5101",
            airline: "东方航空",
            departTime: "07:00",
            arriveTime: "09:15",
            transfers: 0,
            price: 680,
          },
          {
            no: "CA1832",
            airline: "中国国航",
            departTime: "08:00",
            arriveTime: "10:20",
            transfers: 0,
            price: 720,
          },
        ],
      },
      history: [
        { t: 800, minPrice: 760, minFlightNo: "MU5101" },
        { t: 1000, minPrice: 680, minFlightNo: "MU5101" },
      ],
      flightHistory: {
        "MU5101|07:00|09:15": series("MU5101", "07:00", "09:15", [
          [800, 760],
          [1000, 680],
        ]),
        "CA1832|08:00|10:20": series("CA1832", "08:00", "10:20", [
          [1000, 720],
        ]),
      },
    },
    overrides
  );
}

test("buildGroups 按城市对与舱位分组并按日期排序", () => {
  const routes = {
    [KEY_A]: route(),
    [KEY_B]: route({
      departDate: "2026-11-19",
      updatedAt: 1200,
      latest: {
        t: 1200,
        minPrice: 640,
        minFlightNo: "MU5101",
        flights: [
          {
            no: "MU5101",
            airline: "东方航空",
            departTime: "07:00",
            arriveTime: "09:15",
            transfers: 0,
            price: 640,
          },
        ],
      },
      history: [{ t: 1200, minPrice: 640, minFlightNo: "MU5101" }],
      flightHistory: {
        "MU5101|07:00|09:15": series("MU5101", "07:00", "09:15", [[1200, 640]]),
      },
    }),
    [KEY_C]: route({ cabin: "c_f", departDate: "2026-11-18" }),
  };

  const groups = model.buildGroups(routes);
  assert.equal(groups.length, 2);
  const economy = groups.find((group) => group.cabin === "y_s_c_f");
  assert.equal(economy.dates.length, 2);
  assert.deepEqual(
    economy.dates.map((entry) => entry.date),
    ["2026-11-18", "2026-11-19"]
  );
  assert.equal(economy.currentMin, 640);
  assert.equal(economy.lowestDate, "2026-11-19");
  assert.equal(economy.seriesCount, 3);

  const comparison = model.buildComparison(economy);
  assert.equal(comparison.bestDate, "2026-11-19");
  const first = comparison.rows.find((row) => row.date === "2026-11-18");
  assert.equal(first.fromBest, 40);
  assert.equal(first.delta, -80);
  assert.equal(first.historyMin, 680);
  assert.equal(first.isBest, false);
});

test("buildMatrix 合并跨日期航班并处理缺失日期", () => {
  const routes = {
    [KEY_A]: route(),
    [KEY_B]: route({
      departDate: "2026-11-19",
      latest: {
        t: 1200,
        minPrice: 640,
        minFlightNo: "MU5101",
        flights: [
          {
            no: "MU5101",
            airline: "东方航空",
            departTime: "07:00",
            arriveTime: "09:15",
            transfers: 0,
            price: 640,
          },
        ],
      },
    }),
  };
  const group = model.buildGroups(routes).find((item) => item.cabin === "y_s_c_f");
  const matrix = model.buildMatrix(group, { maxRows: 1 });

  assert.deepEqual(
    matrix.dates.map((item) => item.date),
    ["2026-11-18", "2026-11-19"]
  );
  assert.equal(matrix.rows.length, 1);
  assert.equal(matrix.totalRows, 2);
  assert.equal(matrix.hiddenCount, 1);

  const mu = matrix.rows[0];
  assert.equal(mu.no, "MU5101");
  assert.equal(mu.prices["2026-11-18"], 680);
  assert.equal(mu.prices["2026-11-19"], 640);
});

function matrixRoute(flights) {
  return {
    originCode: "SHA",
    originName: "上海",
    destCode: "PEK",
    destName: "北京",
    departDate: "2026-11-18",
    cabin: "y_s_c_f",
    updatedAt: 1000,
    latest: {
      t: 1000,
      minPrice: Math.min.apply(null, flights.map((f) => f.price)),
      minFlightNo: flights[0].no,
      flights: flights,
    },
    history: [],
    flightHistory: {},
  };
}

// 三班航班让「价格 / 用时 / 起飞」三种默认排序得到不同的首行，
// 避免测试无法区分排序是否真的生效。
const SORT_FLIGHTS = [
  {
    no: "MU1001",
    airline: "甲航空",
    departTime: "06:00",
    arriveTime: "10:00",
    transfers: 0,
    price: 900,
  },
  {
    no: "MU2001",
    airline: "乙航空",
    departTime: "08:00",
    arriveTime: "09:30",
    transfers: 0,
    price: 700,
  },
  {
    no: "MU3001",
    airline: "丙航空",
    departTime: "12:00",
    arriveTime: "14:00",
    transfers: 0,
    price: 500,
  },
];

test("buildMatrix 默认先按覆盖日期数、再按最低价排序", () => {
  const group = model.buildGroups({ k: matrixRoute(SORT_FLIGHTS) })[0];
  const firsts = model.buildMatrix(group).rows.map((row) => row.no);
  // 覆盖日期数相同时，按最低价升序：MU3001(500) < MU2001(700) < MU1001(900)。
  assert.deepEqual(firsts, ["MU3001", "MU2001", "MU1001"]);
});

test("buildMatrix 支持按价格、用时、起飞排序并可切换方向", () => {
  const group = model.buildGroups({ k: matrixRoute(SORT_FLIGHTS) })[0];

  const byDuration = model
    .buildMatrix(group, { sortBy: "duration", direction: "asc" })
    .rows.map((row) => row.no);
  // 用时：MU2001（08:00→09:30，1.5h）< MU3001（12:00→14:00，2h）< MU1001（06:00→10:00，4h）。
  assert.deepEqual(byDuration, ["MU2001", "MU3001", "MU1001"]);

  const byDepartDesc = model
    .buildMatrix(group, { sortBy: "depart", direction: "desc" })
    .rows.map((row) => row.no);
  assert.deepEqual(byDepartDesc, ["MU3001", "MU2001", "MU1001"]);

  const byPriceAsc = model
    .buildMatrix(group, { sortBy: "price", direction: "asc" })
    .rows.map((row) => row.no);
  assert.deepEqual(byPriceAsc, ["MU3001", "MU2001", "MU1001"]);

  const byDurationDesc = model
    .buildMatrix(group, { sortBy: "duration", direction: "desc" })
    .rows.map((row) => row.no);
  assert.deepEqual(byDurationDesc, ["MU1001", "MU3001", "MU2001"]);

  const byDepartAsc = model
    .buildMatrix(group, { sortBy: "depart", direction: "asc" })
    .rows.map((row) => row.no);
  assert.deepEqual(byDepartAsc, ["MU1001", "MU2001", "MU3001"]);
});

// 两个日期，同一航班在不同日期的价格顺序相反；另有只在一天出现的航班。
function twoDateSortRoutes() {
  return {
    "oneway:SHA-PEK:2026-11-18:y_s_c_f": matrixRoute([
      { no: "MU1001", airline: "甲航空", departTime: "06:00", arriveTime: "10:00", transfers: 0, price: 900 },
      { no: "MU2001", airline: "乙航空", departTime: "08:00", arriveTime: "09:30", transfers: 0, price: 300 },
      { no: "MU3001", airline: "丙航空", departTime: "12:00", arriveTime: "14:00", transfers: 0, price: 600 },
    ]),
    "oneway:SHA-PEK:2026-11-19:y_s_c_f": Object.assign(
      matrixRoute([
        { no: "MU1001", airline: "甲航空", departTime: "06:00", arriveTime: "10:00", transfers: 0, price: 200 },
        { no: "MU2001", airline: "乙航空", departTime: "08:00", arriveTime: "09:30", transfers: 0, price: 800 },
      ]),
      { departDate: "2026-11-19" }
    ),
  };
}

test("buildMatrix 按选中日期的价格列排序，缺价航班排在最后", () => {
  const group = model.buildGroups(twoDateSortRoutes())[0];

  const onFirst = model
    .buildMatrix(group, { sortBy: "price", direction: "asc", sortDate: "2026-11-18" })
    .rows.map((row) => row.no);
  // 11-18：MU2001(300) < MU3001(600) < MU1001(900)
  assert.deepEqual(onFirst, ["MU2001", "MU3001", "MU1001"]);

  const onSecond = model
    .buildMatrix(group, { sortBy: "price", direction: "asc", sortDate: "2026-11-19" })
    .rows.map((row) => row.no);
  // 11-19：MU1001(200) < MU2001(800)，MU3001 当天无价排最后
  assert.deepEqual(onSecond, ["MU1001", "MU2001", "MU3001"]);

  const onSecondDesc = model
    .buildMatrix(group, { sortBy: "price", direction: "desc", sortDate: "2026-11-19" })
    .rows.map((row) => row.no);
  // 降序时缺价的 MU3001 仍然最后
  assert.deepEqual(onSecondDesc, ["MU2001", "MU1001", "MU3001"]);
});

test("buildMatrix 未指定 sortDate 时价格仍按跨日期最低价排序", () => {
  const group = model.buildGroups(twoDateSortRoutes())[0];
  const rows = model
    .buildMatrix(group, { sortBy: "price", direction: "asc" })
    .rows.map((row) => row.no);
  // 最低价：MU1001(200) < MU2001(300) < MU3001(600)
  assert.deepEqual(rows, ["MU1001", "MU2001", "MU3001"]);
});

test("buildSeriesList 与 decodeSamples 输出趋势数据", () => {
  const routes = { [KEY_A]: route() };
  const group = model.buildGroups(routes).find((item) => item.cabin === "y_s_c_f");
  const list = model.buildSeriesList(group);

  assert.equal(list.length, 2);
  const mu = list.find((item) => item.no === "MU5101");
  assert.equal(mu.stats.current, 680);
  assert.equal(mu.stats.min, 680);
  assert.equal(mu.stats.max, 760);
  assert.equal(mu.stats.change, -80);
  assert.deepEqual(model.decodeSamples(mu.series), [
    { t: 800, minPrice: 760 },
    { t: 1000, minPrice: 680 },
  ]);
});

test("buildOverview 统计路线、航班、样本与估算字节", () => {
  const routes = { [KEY_A]: route(), [KEY_C]: route({ cabin: "c_f" }) };
  const overview = model.buildOverview(routes);
  assert.equal(overview.routeCount, 2);
  assert.equal(overview.groupCount, 2);
  assert.equal(overview.flightCount, 4);
  assert.equal(overview.sampleCount, 6);
  assert.ok(overview.estimatedBytes > 0);
});

test("空数据与缺失字段不会抛错", () => {
  assert.deepEqual(model.buildGroups({}), []);
  assert.deepEqual(model.buildGroups(null), []);
  assert.deepEqual(model.buildComparison(null), { rows: [], bestDate: null });
  assert.deepEqual(model.buildMatrix(null), {
    dates: [],
    rows: [],
    hiddenCount: 0,
    totalRows: 0,
  });
  assert.deepEqual(model.buildSeriesList(null), []);
  assert.deepEqual(model.decodeSamples(null), []);
  assert.equal(model.historyMin({}), null);
  assert.equal(model.historyDelta({}), null);
});

test("selectedFlightsForGroup 按选择顺序返回当前组里仍存在的航班", () => {
  const routes = twoDateSortRoutes();
  const group = model.buildGroups(routes)[0];
  const ids = ["MU3001|12:00|14:00", "NOPE|00:00|01:00", "MU1001|06:00|10:00"];
  const picked = model.selectedFlightsForGroup(group, {
    [group.key]: ids,
  });
  assert.deepEqual(
    picked.map((item) => item.identity),
    ["MU3001|12:00|14:00", "MU1001|06:00|10:00"]
  );
  assert.equal(picked[0].no, "MU3001");
  assert.deepEqual(model.selectedFlightsForGroup(group, {}), []);
  assert.deepEqual(model.selectedFlightsForGroup(null, { x: ids }), []);
});

test("selectedFlightComparison 输出每个日期的关注航班价格与合计", () => {
  const routes = twoDateSortRoutes();
  const group = model.buildGroups(routes)[0];
  const result = model.selectedFlightComparison(group, {
    [group.key]: [
      "MU1001|06:00|10:00",
      "MU3001|12:00|14:00",
    ],
  });
  assert.equal(result.flights.length, 2);
  assert.equal(result.matchedDates, 2);
  const first = result.rows.find((row) => row.date === "2026-11-18");
  assert.equal(first.prices["MU1001|06:00|10:00"], 900);
  assert.equal(first.prices["MU3001|12:00|14:00"], 600);
  assert.equal(first.count, 2);
  assert.equal(first.total, 1500);
  const second = result.rows.find((row) => row.date === "2026-11-19");
  assert.equal(second.prices["MU1001|06:00|10:00"], 200);
  assert.equal(second.prices["MU3001|12:00|14:00"], null);
  assert.equal(second.count, 1);
  assert.equal(second.total, 200);
  // 没有关注航班时返回空结果，不抛错。
  assert.deepEqual(model.selectedFlightComparison(group, {}), {
    flights: [],
    rows: [],
    matchedDates: 0,
  });
  assert.deepEqual(model.selectedFlightComparison(null, { a: ["b"] }), {
    flights: [],
    rows: [],
    matchedDates: 0,
  });
});

test("buildMatrix 的 keepIdentities 让排在 30 行之外关注的航班仍可见", () => {
  const flights = [];
  for (let i = 1; i <= 32; i += 1) {
    flights.push({
      no: "MU40" + String(i).padStart(2, "0"),
      airline: "丁航空",
      departTime: "08:00",
      arriveTime: "10:00",
      transfers: 0,
      price: 500 + i,
    });
  }
  const group = model.buildGroups({ k: matrixRoute(flights) })[0];
  const target = "MU4032|08:00|10:00";

  const plain = model.buildMatrix(group, { maxRows: 30 });
  assert.equal(plain.rows.length, 30);
  assert.equal(
    plain.rows.some((row) => row.identity === target),
    false
  );

  const kept = model.buildMatrix(group, { maxRows: 30, keepIdentities: [target] });
  assert.equal(kept.rows.length, 30);
  assert.equal(kept.rows[kept.rows.length - 1].identity, target);
  assert.equal(kept.totalRows, 32);
  assert.equal(kept.hiddenCount, 2);
  // 仍保持价格升序：被让位的应是排名最靠后的非保留行。
  assert.equal(kept.rows[0].no, "MU4001");
  assert.equal(
    kept.rows.some((row) => row.no === "MU4031"),
    false
  );
});

test("buildMatrix 的 keepIdentities 同时保住前 30 行内关注的航班，并限制总行数", () => {
  const flights = [];
  for (let i = 1; i <= 32; i += 1) {
    flights.push({
      no: "MU40" + String(i).padStart(2, "0"),
      airline: "丁航空",
      departTime: "08:00",
      arriveTime: "10:00",
      transfers: 0,
      price: 500 + i,
    });
  }
  const group = model.buildGroups({ k: matrixRoute(flights) })[0];
  // 第 30 名在初始 top30 内，第 32 名在 top30 外，两者都应保留。
  const both = model.buildMatrix(group, {
    maxRows: 30,
    keepIdentities: ["MU4030|08:00|10:00", "MU4032|08:00|10:00"],
  });
  assert.equal(both.rows.length, 30);
  assert.deepEqual(
    both.rows.map((row) => row.no).slice(-3),
    ["MU4028", "MU4030", "MU4032"]
  );

  const more = [];
  for (let i = 1; i <= 35; i += 1) {
    more.push({
      no: "MU50" + String(i).padStart(2, "0"),
      airline: "丁航空",
      departTime: "08:00",
      arriveTime: "10:00",
      transfers: 0,
      price: 500 + i,
    });
  }
  const bigGroup = model.buildGroups({ k: matrixRoute(more) })[0];
  const allKept = more.map((f) => f.no + "|08:00|10:00");
  const capped = model.buildMatrix(bigGroup, {
    maxRows: 30,
    keepIdentities: allKept,
  });
  assert.ok(capped.rows.length <= 30);
  assert.equal(capped.totalRows, 35);
});

test("selectedFlightsForGroup 在航班本次未出现时回退到 flightHistory", () => {
  const routeData = route({
    flightHistory: {
      "MU9999|01:00|02:00": series("MU9999", "01:00", "02:00", [
        [800, 760],
        [1000, 680],
      ]),
    },
  });
  const group = model.buildGroups({ [KEY_A]: routeData })[0];
  const picked = model.selectedFlightsForGroup(group, {
    [group.key]: ["MU9999|01:00|02:00"],
  });
  assert.equal(picked.length, 1);
  assert.equal(picked[0].identity, "MU9999|01:00|02:00");
  assert.equal(picked[0].no, "MU9999");
  assert.equal(picked[0].departTime, "01:00");
});

test("selectedFlightComparison 与 findFlightByIdentity 对重复身份取最低价，与矩阵一致", () => {
  const duplicate = {
    originCode: "SHA",
    originName: "上海",
    destCode: "PEK",
    destName: "北京",
    departDate: "2026-11-18",
    cabin: "y_s_c_f",
    updatedAt: 1000,
    latest: {
      t: 1000,
      minPrice: 600,
      minFlightNo: "MU5101",
      flights: [
        {
          no: "MU5101",
          airline: "东方航空",
          departTime: "07:00",
          arriveTime: "09:15",
          transfers: 0,
          price: 900,
        },
        {
          no: "MU5101",
          airline: "东方航空",
          departTime: "07:00",
          arriveTime: "09:15",
          transfers: 0,
          price: 600,
        },
      ],
    },
    history: [],
    flightHistory: {},
  };
  const group = model.buildGroups({ k: duplicate })[0];
  const matrix = model.buildMatrix(group, { sortDate: "2026-11-18" });
  assert.equal(matrix.rows[0].prices["2026-11-18"], 600);

  const comparison = model.selectedFlightComparison(group, {
    [group.key]: ["MU5101|07:00|09:15"],
  });
  assert.equal(comparison.rows[0].prices["MU5101|07:00|09:15"], 600);
  assert.equal(comparison.rows[0].total, 600);
});
