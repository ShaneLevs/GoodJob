/**
 * P35 地图与通勤冒烟（jiti 直跑 main / renderer 纯逻辑，不启动 Electron、不联网）。
 *
 * 覆盖：
 * 1. 岗位地图地址 / 外部链接：城市在前、过滤分隔符、显式 mapUrl 优先、高德搜索兜底；
 * 2. 高德 Web 服务封装（假 fetch）：地理编码、驾车 / 骑行 / 公交路径解析、
 *    polyline 解析、错误码中文提示、未配置 Key 拒绝；
 * 3. MapSettingsStore：map.json 0600 密文落盘、公开视图不回明文、清除 Key；
 * 4. CommuteStore：commute.json 0600 读写、地址变化清旧坐标、非法 mode / 坐标归一化；
 * 5. 渲染层距离 / 耗时 / 交通方式文案。
 *
 * 运行：node scripts/p35-map-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { jobAddressForMap, jobCityName, jobMapUrl } = await jiti.import(
  "../src/renderer/src/lib/job-location.ts",
);
const {
  parsePolyline,
  MapService,
  plannedDeparture,
  PLANNED_DEPARTURE_TIME,
} = await jiti.import("../src/main/services/map.ts");
const { MapSettingsStore } = await jiti.import("../src/main/stores/map-settings.ts");
const { CommuteStore } = await jiti.import("../src/main/stores/commute.ts");
const { ensureWorkspaceDirs, rootPaths, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);
const {
  COMMUTE_MODES,
  citiesDiffer,
  formatMapDistance,
  formatMapDuration,
  normalizeCityKey,
} = await jiti.import("../src/renderer/src/lib/map.ts");

let passed = 0;
const ok = (condition, message) => {
  assert.ok(condition, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
};
const eq = (actual, expected, message) => {
  assert.deepEqual(actual, expected, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p35-"));

try {
  console.log("① 岗位地址与外部链接");
  const job = {
    baseLocation: "杭州·余杭",
    locationDetail: "余杭区文一西路 969 号",
    mapUrl: "",
  };
  eq(jobCityName(job.baseLocation), "杭州", "Base地提取城市名");
  eq(jobAddressForMap(job), "杭州余杭区文一西路 969 号", "地理编码地址城市在前、去掉分隔符");
  eq(
    jobAddressForMap({ baseLocation: "杭州·余杭", locationDetail: "杭州市余杭区文一西路 969 号", mapUrl: "" }),
    "杭州市余杭区文一西路 969 号",
    "详细地址已有城市名时不重复前缀",
  );
  eq(
    jobAddressForMap({ baseLocation: "杭州·余杭", locationDetail: "", mapUrl: "" }),
    "杭州 余杭",
    "没有详细地址时退到 Base地",
  );
  const fallback = new URL(jobMapUrl(job));
  ok(fallback.hostname === "uri.amap.com" && fallback.pathname === "/search", "没有 mapUrl 时走高德搜索");
  eq(fallback.searchParams.get("keyword"), "杭州余杭区文一西路 969 号", "高德搜索关键字");
  eq(fallback.searchParams.get("city"), "杭州", "高德搜索 city 提示");
  eq(
    jobMapUrl({ baseLocation: "", locationDetail: "", mapUrl: "https://map.baidu.com/poi/xxx" }),
    "https://map.baidu.com/poi/xxx",
    "显式 mapUrl 优先",
  );
  eq(jobMapUrl({ baseLocation: "", locationDetail: "", mapUrl: "" }), null, "没有地点返回 null");

  console.log("② MapSettingsStore");
  const root = rootPaths(tmp);
  const store = new MapSettingsStore(root);
  eq(await store.toPublic(), { hasApiKey: false, canStoreKey: true }, "初始未配置 Key");
  const saved = await store.save({ apiKey: "amap-secret-key" });
  eq(saved.hasApiKey, true, "保存 Key 后公开视图只标记 hasApiKey");
  assert.ok(!("apiKey" in saved), "公开视图不包含明文 Key");
  const rawMap = fs.readFileSync(root.mapSettings, "utf8");
  ok(!rawMap.includes("amap-secret-key"), "map.json 里没有明文 Key");
  eq(await store.resolveKey(), "amap-secret-key", "主进程解密取回 Key");
  eq((fs.statSync(root.mapSettings).mode & 0o777).toString(8), "600", "map.json 权限 0600");
  const reloaded = new MapSettingsStore(root);
  eq(await reloaded.resolveKey(), "amap-secret-key", "重载后仍能解密");
  eq((await reloaded.save({ apiKey: null })).hasApiKey, false, "null 清除 Key");
  eq(await loadedKey(reloaded), null, "清除后 resolveKey 返回 null");

  console.log("③ 高德 Web 服务封装（假 fetch）");
  // 固定当前时间为 2026-12-19 23:30，验证深夜请求仍按次日早上 08:00 规划公交。
  const service = new MapService(store, () => new Date(2026, 11, 19, 23, 30));
  await store.save({ apiKey: "test-key" });
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(url);
    return { ok: true, status: 200, json: async () => fixtureResponse(url.pathname, url.searchParams) };
  };

  const place = await service.locate("杭州市余杭区文一西路969号", "杭州");
  eq(place.location, { lng: 120.026208, lat: 30.279829 }, "地理编码坐标");
  eq(place.city, "杭州市", "地理编码城市");
  eq(place.formattedAddress, "浙江省杭州市余杭区文一西路969号", "规范地址");
  ok(calls[0].searchParams.get("key") === "test-key", "Key 经 query 传给高德");
  const beforeCache = calls.length;
  await service.locate("杭州市余杭区文一西路969号", "杭州");
  eq(calls.length, beforeCache, "同一地址走进程内缓存");

  const driving = await service.route({
    origin: { lng: 120.026208, lat: 30.279829 },
    destination: { lng: 120.15, lat: 30.3 },
    mode: "driving",
  });
  eq(
    { mode: driving.mode, distance: driving.distanceMeters, duration: driving.durationSeconds },
    { mode: "driving", distance: 1200, duration: 600 },
    "驾车距离 / 耗时",
  );
  eq(driving.polylines.length, 2, "驾车按步骤收集折线");
  ok(
    calls.some((u) => u.pathname === "/v3/direction/driving" && u.searchParams.get("origin") === "120.026208,30.279829"),
    "驾车请求 origin 为 lng,lat",
  );
  ok(
    calls.filter((u) => u.pathname === "/v3/direction/driving").every((u) => !u.searchParams.has("date") && !u.searchParams.has("time")),
    "驾车接口不支持时间参数，不发送",
  );

  const cycling = await service.route({
    origin: { lng: 120.026208, lat: 30.279829 },
    destination: { lng: 120.15, lat: 30.3 },
    mode: "bicycling",
  });
  eq(
    { mode: cycling.mode, distance: cycling.distanceMeters, duration: cycling.durationSeconds },
    { mode: "bicycling", distance: 1500, duration: 300 },
    "骑行 v4 距离 / 耗时",
  );
  eq(cycling.summary, "骑行路线", "骑行摘要");
  ok(
    calls.filter((u) => u.pathname === "/v4/direction/bicycling").every((u) => !u.searchParams.has("date") && !u.searchParams.has("time")),
    "骑行接口不支持时间参数，不发送",
  );

  const transit = await service.route({
    origin: { lng: 120.026208, lat: 30.279829 },
    destination: { lng: 120.15, lat: 30.3 },
    originCity: "杭州市",
    destinationCity: "杭州市",
    mode: "transit",
  });
  eq(
    { mode: transit.mode, distance: transit.distanceMeters, duration: transit.durationSeconds },
    { mode: "transit", distance: 5600, duration: 1800 },
    "公交距离 / 耗时",
  );
  eq(transit.summary, "地铁2号线(朝阳->古翠路) → 31路", "公交线路摘要");
  eq(transit.polylines.length, 4, "公交折线含步行 + 公交分段");
  eq(
    transit.legs.map((leg) => leg.mode),
    ["walking", "subway", "walking", "bus"],
    "公交分段按 步行 / 地铁 / 步行 / 公交 拆开",
  );
  const subwayLeg = transit.legs[1];
  eq(
    subwayLeg.stations.map((station) => `${station.role}:${station.name}`),
    ["departure:沈塘桥", "via:文三路", "arrival:海创园"],
    "地铁线路带起终点与途经站",
  );
  eq(subwayLeg.from, { lng: 120.149501, lat: 30.277992 }, "地铁段起点为始发站");
  eq(subwayLeg.to, { lng: 120.020641, lat: 30.280071 }, "地铁段终点为到达站");
  ok(
    calls.some((u) => u.pathname === "/v3/direction/transit/integrated" && u.searchParams.get("city") === "杭州市"),
    "公交请求带 city",
  );
  const transitCall = calls.find((u) => u.pathname === "/v3/direction/transit/integrated");
  eq(
    { date: transitCall?.searchParams.get("date"), time: transitCall?.searchParams.get("time") },
    { date: "2026-12-20", time: "08:00" },
    "公交请求带次日早上 08:00 的日期与时间（深夜请求不会被停运影响）",
  );
  eq(PLANNED_DEPARTURE_TIME, "08:00", "规划出发时间固定为 08:00");
  eq(
    plannedDeparture(new Date(2026, 11, 19, 7, 30)),
    { date: "2026-12-19", time: "08:00" },
    "早上 8 点前请求用当天 08:00",
  );
  eq(
    plannedDeparture(new Date(2026, 11, 19, 8, 0)),
    { date: "2026-12-20", time: "08:00" },
    "早上 8 点后请求用次日 08:00",
  );

  // 新 Key 的低 QPS 限流：首次返回 CUQPS_HAS_EXCEEDED_THE_LIMIT，短暂退避后重试成功。
  let limitedCalls = 0;
  let limitedDelayMs = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.searchParams.get("address") === "限流测试地址") {
      limitedCalls += 1;
      if (limitedCalls === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: "0", info: "CUQPS_HAS_EXCEEDED_THE_LIMIT", infocode: "10021" }),
        };
      }
    }
    return realFetch(input);
  };
  const started = Date.now();
  const limitedPlace = await service.locate("限流测试地址", "杭州");
  limitedDelayMs = Date.now() - started;
  eq(limitedCalls, 2, "限流错误短暂退避后自动重试");
  ok(limitedDelayMs >= 500, "限流重试确实等待了退避时间");
  ok(limitedPlace.formattedAddress.length > 0, "重试后拿到地理编码结果");
  globalThis.fetch = realFetch;

  // 未配置 Key：拒绝并给设置引导
  await store.save({ apiKey: null });
  await assert.rejects(
    () => service.route({ origin: { lng: 120, lat: 30 }, destination: { lng: 121, lat: 31 }, mode: "driving" }),
    /设置 → 地图与通勤/,
    "未配置 Key 时拒绝路径规划",
  );
  await store.save({ apiKey: "bad-key" });
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: "0", info: "INVALID_USER_KEY", infocode: "10001" }),
  });
  await assert.rejects(() => service.locate("北京市"), /Web 服务 Key 无效/, "常见错误码转中文提示");
  const testResult = await service.test();
  eq(testResult.ok, false, "测试接口如实返回失败");
  ok(testResult.message.includes("Key 无效"), "测试失败信息可读");
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: "0", info: "ENGINE_RESPONSE_DATA_ERROR", infocode: "20803" }),
  });
  await assert.rejects(() => service.locate("不存在的地址"), /没有找到匹配结果/, "空结果错误转中文提示");
  globalThis.fetch = async (input) => ({
    ok: true,
    status: 200,
    json: async () => fixtureResponse(new URL(String(input)).pathname),
  });
  eq((await service.test()).ok, true, "测试接口成功后返回可用");

  console.log("④ 解析与通勤偏好 Store");
  eq(
    parsePolyline("120.1,30.1;bad;120.2,30.2"),
    [
      { lng: 120.1, lat: 30.1 },
      { lng: 120.2, lat: 30.2 },
    ],
    "polyline 过滤坏点",
  );
  const wsPaths = workspacePaths(tmp, "ws_mapaaaaaaa");
  ensureWorkspaceDirs(wsPaths);
  const commutes = new CommuteStore(wsPaths);
  eq(
    commutes.get(),
    { homeAddress: "", homeCity: "", homeLocation: null, mode: "transit", savedHomes: [] },
    "通勤默认值",
  );
  const savedCommute = commutes.save({
    homeAddress: "  杭州市西湖区文三路 100 号 ",
    homeCity: "杭州市",
    homeLocation: { lng: 120.13, lat: 30.28 },
    mode: "bicycling",
  });
  const firstHome = {
    address: "杭州市西湖区文三路 100 号",
    city: "杭州市",
    location: { lng: 120.13, lat: 30.28 },
  };
  eq(
    savedCommute,
    {
      homeAddress: "杭州市西湖区文三路 100 号",
      homeCity: "杭州市",
      homeLocation: { lng: 120.13, lat: 30.28 },
      mode: "bicycling",
      savedHomes: [firstHome],
    },
    "通勤偏好保存并归一化，旧调用自动补进历史地址",
  );
  eq(
    (fs.statSync(wsPaths.commute).mode & 0o777).toString(8),
    "600",
    "commute.json 权限 0600",
  );
  const reloadedCommute = new CommuteStore(wsPaths);
  eq(reloadedCommute.get().mode, "bicycling", "通勤偏好重载");
  const secondHome = {
    address: "上海市徐汇区漕溪北路 1 号",
    city: "上海市",
    location: { lng: 121.43, lat: 31.19 },
  };
  const multiple = reloadedCommute.save({
    savedHomes: [firstHome, secondHome],
    homeAddress: secondHome.address,
    homeCity: secondHome.city,
    homeLocation: secondHome.location,
    mode: "driving",
  });
  eq(multiple.savedHomes.length, 2, "多个居住地址同时保存");
  eq(multiple.homeAddress, secondHome.address, "当前居住地切到第二个");
  reloadedCommute.save({ savedHomes: [firstHome] });
  eq(reloadedCommute.get().savedHomes.map((h) => h.address), [firstHome.address], "删除一个保存地址");
  const reAdded = reloadedCommute.save({
    savedHomes: [firstHome, secondHome],
    homeAddress: secondHome.address,
    homeCity: secondHome.city,
    homeLocation: secondHome.location,
  });
  eq(reAdded.savedHomes.length, 2, "删除后重新录入同一条地址会再次保存");
  const addressChanged = reloadedCommute.save({ homeAddress: "上海市徐汇区漕溪北路 1 号", mode: "driving", savedHomes: [firstHome, secondHome] });
  eq(addressChanged.homeAddress, secondHome.address, "显式保存新的当前地址");
  const cleared = reloadedCommute.save({ homeAddress: "", homeCity: "", homeLocation: null, savedHomes: [firstHome] });
  eq(cleared.homeAddress, "", "清空当前居住地");
  eq(cleared.homeLocation, null, "清空当前居住地同时清坐标");
  eq(cleared.savedHomes.length, 1, "清空当前居住地不删历史记录");
  eq(
    reloadedCommute.save({ homeLocation: { lng: 999, lat: 30 }, mode: "fly" }).homeLocation,
    null,
    "非法坐标 / 模式回落",
  );

  // 旧版单地址 commute.json 读取时自动迁进 savedHomes。
  const legacyPaths = workspacePaths(tmp, "ws_maplegacyaa");
  ensureWorkspaceDirs(legacyPaths);
  fs.writeFileSync(
    legacyPaths.commute,
    JSON.stringify({
      homeAddress: "杭州市西湖区文三路 100 号",
      homeCity: "杭州市",
      homeLocation: { lng: 120.13, lat: 30.28 },
      mode: "transit",
    }),
  );
  const migrated = new CommuteStore(legacyPaths);
  eq(migrated.get().savedHomes, [firstHome], "旧版单地址自动迁进多地址历史");

  // 跨城判断：城市名去「市」后比较；任一为空不拦。
  eq(normalizeCityKey(" 杭州市 "), "杭州", "城市名归一化");
  eq(citiesDiffer("杭州市", "上海市"), true, "杭州与上海判定跨城");
  eq(citiesDiffer("杭州市", "杭州·余杭"), false, "杭州市与杭州·余杭不算跨城");
  eq(citiesDiffer("", "上海市"), false, "城市缺失时不拦通勤");

  console.log("⑤ 渲染层文案");
  eq(formatMapDistance(800), "800 米", "距离米");
  eq(formatMapDistance(1234), "1.2 公里", "距离公里");
  eq(formatMapDistance(0), "—", "距离缺省");
  eq(formatMapDuration(480), "8 分钟", "耗时分钟");
  eq(formatMapDuration(4200), "1 小时 10 分钟", "耗时小时 + 分钟");
  eq(formatMapDuration(0), "—", "耗时缺省");
  eq(COMMUTE_MODES.map((m) => m.value), ["transit", "bicycling", "driving"], "三种交通方式");

  console.log(`\nP35 地图与通勤冒烟通过（${passed} 条断言）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

async function loadedKey(store) {
  return await store.resolveKey();
}

function fixtureResponse(pathname, params) {
  if (pathname === "/v3/geocode/geo") {
    return {
      status: "1",
      info: "OK",
      count: "1",
      geocodes: [
        {
          formatted_address: "浙江省杭州市余杭区文一西路969号",
          city: "杭州市",
          province: "浙江省",
          location: "120.026208,30.279829",
        },
      ],
    };
  }
  if (pathname === "/v3/direction/driving") {
    return {
      status: "1",
      info: "OK",
      route: {
        paths: [
          {
            distance: "1200",
            duration: "600",
            steps: [
              { distance: "500", duration: "200", polyline: "120.026208,30.279829;120.08,30.29" },
              { distance: "700", duration: "400", polyline: "120.08,30.29;120.15,30.3" },
            ],
          },
        ],
      },
    };
  }
  if (pathname === "/v4/direction/bicycling") {
    return {
      errcode: 0,
      errmsg: "OK",
      data: {
        paths: [
          {
            distance: 1500,
            duration: 300,
            steps: [
              { distance: 1500, duration: 300, polyline: "120.026208,30.279829;120.15,30.3" },
            ],
          },
        ],
      },
    };
  }
  if (pathname === "/v3/direction/transit/integrated") {
    return {
      status: "1",
      info: "OK",
      route: {
        transits: [
          {
            duration: "1800",
            distance: "5600",
            segments: [
              {
                walking: {
                  distance: "400",
                  duration: "300",
                  steps: [{ polyline: "120.026208,30.279829;120.030,30.280" }],
                },
                bus: {
                  buslines: [
                    {
                      name: "地铁2号线(朝阳->古翠路)",
                      type: "地铁线路",
                      distance: "4200",
                      duration: "1200",
                      departure_stop: { name: "沈塘桥", location: "120.149501,30.277992" },
                      via_stops: [
                        { name: "文三路", location: "120.129964,30.276862" },
                      ],
                      arrival_stop: { name: "海创园", location: "120.020641,30.280071" },
                      polyline: "120.149501,30.277992;120.14,30.279",
                    },
                  ],
                },
              },
              {
                walking: {
                  distance: "500",
                  duration: "150",
                  steps: [{ polyline: "120.14,30.29;120.145,30.295" }],
                },
                bus: {
                  buslines: [
                    {
                      name: "31路",
                      type: "普通公交",
                      distance: "500",
                      duration: "150",
                      departure_stop: { name: "海创园", location: "120.0205,30.28" },
                      arrival_stop: { name: "公司门口", location: "120.15,30.3" },
                      polyline: "120.145,30.295;120.15,30.3",
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    };
  }
  return { status: "1", info: "OK" };
}
