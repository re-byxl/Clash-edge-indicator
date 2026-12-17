"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const C = require("../common.js");

// 示例节点名：带一个方括号前缀和 emoji 国旗，覆盖订阅里常见的命名形状。
const US_LEAF = "[示例] \u{1F1FA}\u{1F1F8} 美国-IEPL-05";

function connection(host, chains, extra = {}) {
  return {
    id: extra.id || `${host}:${(chains || []).join("|")}`,
    upload: extra.upload || 0,
    download: extra.download || 0,
    start: extra.start || "2026-12-17T10:00:00.000Z",
    chains: chains || [],
    rule: extra.rule || "Match",
    rulePayload: extra.rulePayload || "",
    metadata: {
      host,
      destinationIP: extra.destinationIP || "",
      destinationPort: extra.destinationPort || "443",
      remoteDestination: extra.remoteDestination || "",
      network: extra.network || "tcp",
      dnsMode: extra.dnsMode || "normal",
      type: extra.type || "HTTPS",
      inboundName: extra.inboundName || "DEFAULT-MIXED",
      ...extra.metadata
    }
  };
}

// ------------------------------------------------------------------ 地区识别

test("detectRegion：节点名里位置最靠前的地区优先", () => {
  assert.equal(C.detectRegion(US_LEAF).code, "US");
  assert.equal(C.detectRegion("US-HK-IPLC").code, "US", "开头的地区是出口");
  assert.equal(C.detectRegion("HK-US").code, "HK");
  assert.equal(C.detectRegion("Status-01"), null, "单词内部的 us 不应被当成美国");
  assert.equal(C.detectRegion("Plus-01"), null, "Plus 不应被 us 命中");
  assert.equal(C.detectRegion("U"), null, "单独的字母 U 不应被当成英国");
});

test("detectRegion：emoji 国旗与常见写法", () => {
  assert.equal(C.detectRegion("\u{1F1EF}\u{1F1F5}东京 01").source, "emoji");
  assert.equal(C.detectRegion("JP-Tokyo").code, "JP");
  assert.equal(C.detectRegion("美西-02").code, "US");
  assert.equal(C.detectRegion("新加坡 Singtel").code, "SG");
  assert.equal(C.detectRegion("台灣 Hinet").code, "TW");
  assert.equal(C.detectRegion("伦敦").code, "UK");
  assert.equal(C.detectRegion("Frankfurt"), null, "法兰克福的英文不带国家标识");
  assert.equal(C.detectRegion("DE-Frankfurt").code, "DE");
  assert.equal(C.detectRegion("首尔").code, "KR");
  assert.equal(C.detectRegion("Canada").code, "CA");
  assert.equal(C.detectRegion("巴黎").code, "FR");
  assert.equal(C.detectRegion("AU-Sydney").code, "AU");
  assert.equal(C.detectRegion("洛杉矶 DC1").code, "US");
  assert.equal(C.detectRegion("釜山").code, "KR");
  assert.equal(C.detectRegion("US-SJC-01").code, "US");
});

test("detectRegion：手动映射优先，且不区分大小写", () => {
  const mappings = [{ pattern: "IEPL-05", region: "JP" }];
  assert.deepEqual(
    { code: C.detectRegion(US_LEAF, mappings).code, source: C.detectRegion(US_LEAF, mappings).source },
    { code: "JP", source: "manual" }
  );
  assert.equal(C.detectRegion("iepl-05", mappings).code, "JP");
  assert.equal(C.detectRegion("节点A", [{ pattern: "x", region: "ZZ" }]), null, "未知地区码的映射被忽略");
});

test("detectRegion：没有国旗图标的地区按 emoji、中文名和大写缩写识别", () => {
  assert.equal(C.detectRegion("[示例] \u{1F1EB}\u{1F1EE} Basic-芬兰-01").code, "FI");
  assert.equal(C.detectRegion("[示例] AE 迪拜-Pro-01").code, "AE");
  assert.equal(C.detectRegion("瑞士-Pro-01").code, "CH");
  assert.equal(C.detectRegion("瑞典 Pro").code, "SE");
  assert.equal(C.detectRegion("印度-Pro-01").code, "IN");
  assert.equal(C.detectRegion("印尼雅加达").code, "ID");
  assert.equal(C.detectRegion("印度尼西亚 01").code, "ID", "印度尼西亚不能被当成印度");
  assert.equal(C.detectRegion("IT-Milan").code, "IT");
  assert.equal(C.detectRegion("in 01"), null, "小写的 in 不是国家码");
  assert.equal(C.detectRegion("my node"), null, "小写的 my 不是国家码");

  const withoutIcon = ["NL", "FI", "CH", "IT", "SE", "TR", "RU", "AE", "IN", "ID", "MY", "TH", "VN", "PH", "BR", "AR"];
  for (const code of withoutIcon) {
    const region = C.REGION_BY_CODE.get(code);
    assert.ok(region, code);
    assert.equal(C.detectRegion(region.flag).code, code, `${code} 的 emoji 国旗`);
    assert.equal(C.detectRegion(region.name).code, code, `${code} 的中文名`);
    assert.equal(C.detectRegion(`${code}-01`).code, code, `${code} 的大写缩写`);
    assert.equal(region.icon, "proxy", `${code} 没有专属国旗图标，用通用图标`);
  }
  // 有专属国旗图标的地区仍然用各自的图标。
  for (const [code, icon] of [["HK", "hk"], ["US", "us"], ["JP", "jp"], ["SG", "sg"], ["TW", "tw"], ["UK", "uk"], ["DE", "de"], ["KR", "kr"], ["CA", "ca"], ["FR", "fr"], ["AU", "au"]]) {
    assert.equal(C.REGION_BY_CODE.get(code).icon, icon);
    assert.equal(C.detectRegion(C.REGION_BY_CODE.get(code).flag).code, code);
  }
});

// ------------------------------------------------------------------ 节点判定

test("getLeaf：实际节点在 chains[0]，策略组在后", () => {
  const groups = new Set(["美国分组", "自动选择", "主分组", "兜底规则"]);
  const chains = [US_LEAF, "美国分组", "自动选择", "主分组"];
  assert.equal(C.getLeaf(chains, groups), US_LEAF);
  assert.equal(C.getLeaf(chains, null), US_LEAF, "拿不到策略组集合时退回 chains[0]");
  assert.equal(C.getLeaf(["DIRECT", "兜底规则"]), "DIRECT");
  assert.equal(C.getLeaf(["GLOBAL", "节点A"]), "节点A", "没有策略组集合时 GLOBAL 视为策略组");
  assert.equal(C.getLeaf([]), "");
  assert.equal(C.getLeaf(undefined), "");
});

test("classifyNode：只在实际节点上识别地区", () => {
  const groups = new Set(["美国分组", "主分组", "香港自动"]);
  const own = C.classifyNode([US_LEAF, "美国分组", "主分组"], groups);
  assert.equal(own.kind, "proxy");
  assert.equal(own.code, "US");
  assert.equal(own.inferred, false);
  assert.equal(own.leaf, US_LEAF);

  // 实际节点是日本，策略组名带“美国”：不能被策略组名带偏。
  const jp = C.classifyNode(["\u{1F1EF}\u{1F1F5}东京 01", "美国分组", "主分组"], groups);
  assert.equal(jp.code, "JP");
  assert.equal(jp.inferred, false);
});

test("classifyNode：实际节点识别不出地区时回退到策略组名并标注推断", () => {
  const groups = new Set(["美国分组", "主分组"]);
  const node = C.classifyNode(["node-07", "美国分组", "主分组"], groups);
  assert.equal(node.code, "US");
  assert.equal(node.inferred, true);
  assert.equal(node.leaf, "node-07");
});

test("classifyNode：识别不出时用通用节点；名字里带 Direct 的节点不算直连", () => {
  const generic = C.classifyNode(["节点A", "主分组"], new Set(["主分组"]));
  assert.equal(generic.kind, "proxy");
  assert.equal(generic.code, "");
  assert.equal(generic.icon, "proxy");

  const notDirect = C.classifyNode(["Direct-香港", "Proxy"], new Set(["Proxy"]));
  assert.equal(notDirect.kind, "proxy");
  assert.equal(notDirect.code, "HK");

  assert.equal(C.classifyNode(["HK-Direct-01"], null).kind, "proxy");
  assert.equal(C.classifyNode(["HK-Direct-01"], null).code, "HK");
});

test("classifyNode：DIRECT / REJECT 要严格等于实际节点", () => {
  assert.equal(C.classifyNode(["DIRECT", "兜底规则"]).kind, "direct");
  assert.equal(C.classifyNode(["direct"]).code, "DIR");
  assert.equal(C.classifyNode(["REJECT"]).kind, "reject");
  assert.equal(C.classifyNode(["REJECT-DROP"]).code, "REJ");
  assert.equal(C.classifyNode([], null).kind, "unknown");
  assert.equal(C.classifyNode(undefined, null).icon, "idle");
});

test("badgeOf", () => {
  assert.deepEqual(C.badgeOf({ kind: "proxy", code: "US" }), { text: "US", color: C.BADGE_COLORS.region });
  assert.deepEqual(C.badgeOf({ kind: "proxy", code: "" }), { text: "VPN", color: C.BADGE_COLORS.vpn });
  assert.deepEqual(C.badgeOf({ kind: "direct" }), { text: "DIR", color: C.BADGE_COLORS.direct });
  assert.deepEqual(C.badgeOf({ kind: "reject" }), { text: "REJ", color: C.BADGE_COLORS.reject });
  assert.deepEqual(C.badgeOf({ kind: "unknown" }), { text: "", color: C.BADGE_COLORS.region });
  assert.equal(C.badgeOf(null).text, "");
});

test("formatChain 自上而下", () => {
  assert.equal(C.formatChain([US_LEAF, "美国分组", "主分组"]), `主分组 › 美国分组 › ${US_LEAF}`);
  assert.equal(C.formatChain([]), "");
});

// ------------------------------------------------------------------ 主机名与设置

test("normalizeHost / hostOf / isIp", () => {
  assert.equal(C.normalizeHost("A.Example.com:443"), "a.example.com");
  assert.equal(C.normalizeHost("[2606:4700::1]:443"), "[2606:4700::1]");
  assert.equal(C.normalizeHost("2606:4700::1"), "2606:4700::1");
  assert.equal(C.normalizeHost(""), "");
  assert.equal(C.normalizeHost(null), "");
  assert.equal(C.hostOf("https://A.Example.com:443/path?q=1"), "a.example.com");
  assert.equal(C.hostOf("edge://settings/"), "settings");
  assert.equal(C.hostOf("not a url"), "");
  assert.equal(C.isIp("1.2.3.4"), true);
  assert.equal(C.isIp("[2606:4700::1]"), true);
  assert.equal(C.isIp("example.com"), false);
});

test("validateController 只接受回环地址", () => {
  assert.deepEqual(C.validateController("http://127.0.0.1:9090/"), { ok: true, value: "http://127.0.0.1:9090" });
  assert.deepEqual(C.validateController("127.0.0.1:9090"), { ok: true, value: "http://127.0.0.1:9090" });
  assert.deepEqual(C.validateController("http://localhost:9097"), { ok: true, value: "http://localhost:9097" });
  assert.equal(C.validateController("http://192.168.1.1:9090").ok, false);
  assert.equal(C.validateController("https://example.com").ok, false);
  assert.equal(C.validateController("http://127.0.0.1:70000").ok, false);
  assert.equal(C.validateController("   ").ok, false);
});

test("normalizeSettings 合并默认值并清洗", () => {
  assert.deepEqual(C.normalizeSettings({}), C.DEFAULTS);
  assert.deepEqual(C.normalizeSettings(null), C.DEFAULTS);
  const s = C.normalizeSettings({
    controller: "http://127.0.0.1:9097",
    popupInterval: "3000",
    backgroundInterval: 0,
    badgeText: false,
    regionMappings: [{ pattern: "  IEPL-05 ", region: "JP" }, { pattern: "", region: "US" }, { pattern: "x", region: "ZZ" }, "junk"]
  });
  assert.equal(s.controller, "http://127.0.0.1:9097");
  assert.equal(s.popupInterval, 3000);
  assert.equal(s.backgroundInterval, 0);
  assert.equal(s.badgeText, false);
  assert.deepEqual(s.regionMappings, [{ pattern: "IEPL-05", region: "JP" }]);
  assert.equal(C.normalizeSettings({ popupInterval: 10 }).popupInterval, 500);
});

// ------------------------------------------------------------------ 连接归属与摘要

test("normalizeConnections：取 leaf、目标 IP 只在直连时有值、remoteDestination 是节点入口 IP", () => {
  const groups = new Set(["兜底规则", "美国分组"]);
  const { conns, byHost } = C.normalizeConnections({
    connections: [
      connection("www.example.com", [US_LEAF, "美国分组"], { id: "a", remoteDestination: "5.6.7.8", download: "10", upload: "2", start: "2026-12-17T10:00:00.000Z" }),
      connection("baidu.com", ["DIRECT", "兜底规则"], { id: "b", destinationIP: "1.2.3.4", remoteDestination: "1.2.3.4", start: "invalid" })
    ]
  }, { groupNames: groups });

  assert.equal(conns.length, 2);
  assert.equal(conns[0].leaf, US_LEAF);
  assert.equal(conns[0].node.code, "US");
  assert.equal(conns[0].ip, "", "代理连接的目标 IP 由节点远程解析");
  assert.equal(conns[0].remoteResolved, true);
  assert.equal(conns[0].nodeEntryIp, "5.6.7.8");
  assert.equal(conns[0].download, 10);
  assert.equal(conns[0].start, Date.parse("2026-12-17T10:00:00.000Z"));
  assert.equal(conns[0].inbound, "proxy");

  assert.equal(conns[1].node.kind, "direct");
  assert.equal(conns[1].ip, "1.2.3.4");
  assert.equal(conns[1].nodeEntryIp, "");
  assert.deepEqual(byHost.get("baidu.com"), [conns[1]]);
});

test("normalizeConnections：host 为空时退到 sniffHost；入口识别", () => {
  const { conns } = C.normalizeConnections({
    connections: [
      connection("", ["DIRECT"], { metadata: { sniffHost: "Sniffed.Example.com", type: "Tun", inboundName: "DEFAULT-TUN", dnsMode: "fake-ip" } }),
      connection("", ["DIRECT"], { metadata: { type: "Tun", remoteDestination: "9.9.9.9" } })
    ]
  }, { groupNames: new Set() });
  assert.equal(conns[0].host, "sniffed.example.com");
  assert.equal(conns[0].sniffHost, "");
  assert.equal(conns[0].inbound, "tun");
  assert.equal(conns[1].host, "", "remoteDestination 是 IP，不能当作主机名");
  assert.equal(C.normalizeConnections(null).conns.length, 0);
});

test("attributeConnections：按请求过的主机名归属，跨域名子资源也算进来", () => {
  const raw = [
    connection("www.example.com", [US_LEAF, "美国分组"], { id: "main", download: 5 }),
    connection("cdn.example.net", [US_LEAF, "美国分组"], { id: "cdn", download: 50 }),
    connection("fonts.public.com", ["DIRECT", "兜底规则"], { id: "shared", download: 1 }),
    connection("secret.other.org", ["DIRECT", "兜底规则"], { id: "other" })
  ];
  const { conns, byHost } = C.normalizeConnections({ connections: raw }, { groupNames: new Set(["兜底规则", "美国分组"]) });
  const tabHosts = { 1: { "cdn.example.net": 1, "fonts.public.com": 1 }, 2: { "fonts.public.com": 1 } };
  const tabs = [
    { id: 1, url: "https://www.example.com/page", title: "Example" },
    { id: 2, url: "https://second.test/", title: "Second" },
    { id: 3, url: "edge://settings", title: "Settings" }
  ];
  const { byTab } = C.attributeConnections(conns, byHost, tabHosts, tabs);
  const byId = Object.fromEntries(conns.map(conn => [conn.id, conn]));

  assert.deepEqual(byId.main.tabIds, [1], "标签页自身域名并入");
  assert.deepEqual(byId.cdn.tabIds, [1], "跨域名子资源按请求记录归属");
  assert.deepEqual(byId.shared.tabIds, [1, 2], "多个标签页共用的连接都归属");
  assert.deepEqual(byId.other.tabIds, []);
  assert.equal(byId.other.browser, false);
  assert.equal(byId.cdn.browser, true);
  assert.deepEqual(byTab.get(1).map(conn => conn.id).sort(), ["cdn", "main", "shared"]);
  assert.equal(byTab.get(3).length, 0, "非网页标签页不并入自身主机名");
});

test("summarizeTab：主连接、连接数、流量与多节点", () => {
  const tab = { id: 1, url: "https://www.example.com/x", title: "Example", windowId: 7, index: 2 };
  const make = (host, chains, download, start) => C.normalizeConnections({
    connections: [connection(host, chains, { download, start, destinationIP: "1.1.1.1" })]
  }, { groupNames: new Set(["兜底规则", "美国分组"]) }).conns[0];

  const mine = [
    make("cdn.example.net", [US_LEAF, "美国分组"], 5000, "2026-12-17T10:00:00Z"),
    make("www.example.com", ["\u{1F1EF}\u{1F1F5}东京 01", "美国分组"], 100, "2026-12-17T10:01:00Z"),
    make("www.example.com", [US_LEAF, "美国分组"], 300, "2026-12-17T10:02:00Z")
  ];
  const summary = C.summarizeTab(tab, mine, {});
  assert.equal(summary.state, "connected");
  assert.equal(summary.leaf, US_LEAF, "主连接取与标签页主机名相同的连接里下载量最大的");
  assert.equal(summary.activeCount, 3);
  assert.equal(summary.nodeCount, 2);
  assert.deepEqual(summary.nodes.map(node => node.leaf), [US_LEAF, "\u{1F1EF}\u{1F1F5}东京 01"]);
  assert.equal(summary.download, 5400);

  // 没有与主机名相同的连接时，取下载量最大的归属连接。
  assert.equal(C.summarizeTab(tab, [mine[0]], {}).leaf, US_LEAF);

  const idle = C.summarizeTab(tab, [], { "www.example.com": { leaf: US_LEAF } });
  assert.equal(idle.state, "idle");
  assert.equal(idle.previous.leaf, US_LEAF);

  assert.equal(C.summarizeTab({ id: 3, url: "edge://settings" }, [], {}).state, "unsupported");
  assert.equal(C.summarizeTab(tab, null, {}).state, "idle");
});

test("pickPrimary：同流量时取更新的连接，且结果确定", () => {
  const make = (id, download, start) => ({ id, host: "a.com", download, start });
  assert.equal(C.pickPrimary([make("a", 10, 1), make("b", 30, 1), make("c", 20, 9)], "a.com").id, "b");
  assert.equal(C.pickPrimary([make("a", 10, 1), make("b", 10, 9)], "a.com").id, "b");
  assert.equal(C.pickPrimary([make("b", 10, 9), make("a", 10, 1)], "a.com").id, "b");
  assert.equal(C.pickPrimary([], "a.com"), null);
});

// ------------------------------------------------------------------ 最近一次观测

test("touchLastResult：变化时写入，不变时每分钟才刷新时间戳，超过上限淘汰最旧的", () => {
  const last = {};
  const info = { host: "a.com", leaf: US_LEAF, chains: [US_LEAF, "美国分组"], rule: "Match", rulePayload: "", node: { code: "US" } };
  assert.equal(C.touchLastResult(last, info, 1000), true);
  assert.equal(last["a.com"].observedAt, 1000);
  assert.equal(C.touchLastResult(last, info, 30000), false, "没变化不刷新");
  assert.equal(C.touchLastResult(last, info, 61001), true, "满一分钟刷新时间戳");
  assert.equal(last["a.com"].observedAt, 61001);
  assert.equal(C.touchLastResult(last, { ...info, leaf: "node-07" }, 62000), true, "节点变了立即写入");
  assert.equal(last["a.com"].leaf, "node-07");

  for (let i = 0; i < 205; i++) C.touchLastResult(last, { ...info, host: `h${i}.test`, leaf: `n${i}` }, 70000 + i);
  assert.equal(Object.keys(last).length, 200);
  assert.equal(last["a.com"], undefined, "最旧的被淘汰");
  assert.ok(last["h204.test"]);
});

// ------------------------------------------------------------------ DNS 与格式化

test("parseDnsAnswer", () => {
  assert.deepEqual(
    C.parseDnsAnswer({ Status: 0, Answer: [{ name: "example.com.", type: 1, TTL: 155, data: "172.66.147.243" }, { type: 5, TTL: 1, data: "edge.example.net." }] }),
    { state: "ok", ips: [{ ip: "172.66.147.243", ttl: 155, type: "A" }] }
  );
  assert.deepEqual(C.parseDnsAnswer({ Status: 3 }), { state: "nxdomain", ips: [] });
  assert.deepEqual(C.parseDnsAnswer({ Status: 0 }), { state: "empty", ips: [] });
  assert.deepEqual(C.parseDnsAnswer({ Status: 2 }), { state: "error", ips: [] });
  assert.equal(C.parseDnsAnswer({ Status: 0, Answer: [{ type: 28, TTL: 60, data: "2606:4700::1" }] }).ips[0].type, "AAAA");
  assert.equal(C.dnsQueryPath("example.com", "A"), "/dns/query?name=example.com&type=A");
});

test("formatBytes / formatElapsed / formatRelative / formatClock", () => {
  assert.equal(C.formatBytes(0), "0 B");
  assert.equal(C.formatBytes(1536), "1.5 KB");
  assert.equal(C.formatBytes(782142940), "746 MB");
  assert.equal(C.formatBytes("junk"), "0 B");

  assert.equal(C.formatElapsed(0), "0 秒");
  assert.equal(C.formatElapsed(90500), "1 分钟");
  assert.equal(C.formatElapsed(5400000), "1 小时 30 分钟");
  assert.equal(C.formatElapsed(7200000), "2 小时");
  assert.equal(C.formatElapsed(90000000), "1 天 1 小时");

  assert.equal(C.formatRelative(0, 0), "刚刚");
  assert.equal(C.formatRelative(0, 44999), "刚刚");
  assert.equal(C.formatRelative(0, 61000), "1 分钟前");
  assert.equal(C.formatRelative(0, 5 * 60000), "5 分钟前");
  assert.equal(C.formatRelative(0, 3601000), "1 小时前");
  assert.equal(C.formatRelative(0, 86401000), "1 天前");

  const clock = C.formatClock(new Date(2026, 11, 17, 9, 5, 7).getTime());
  assert.equal(clock, "09:05:07");
  assert.equal(C.formatClock(0), "");
});

test("listProviderNodes / groupNamesFromProxies", () => {
  const groups = C.groupNamesFromProxies({
    proxies: {
      "主分组": { name: "主分组", type: "Selector" },
      "美国分组": { name: "美国分组", type: "URLTest" },
      DIRECT: { name: "DIRECT", type: "Direct" },
      "节点": { name: "节点", type: "Vless" }
    }
  });
  assert.deepEqual(new Set(groups), new Set(["主分组", "美国分组"]));

  const nodes = C.listProviderNodes({
    providers: {
      "provider-a": { proxies: [{ name: US_LEAF, type: "Vless" }, { name: "node-07", type: "Vless" }, { name: "组", type: "Selector" }] },
      default: { proxies: [{ name: US_LEAF, type: "Vless" }, { name: "DIRECT", type: "Direct" }] }
    }
  }, []);
  // 识别不出地区的排在前面。
  assert.deepEqual(nodes, [
    { name: "node-07", provider: "provider-a", code: "" },
    { name: US_LEAF, provider: "provider-a", code: "US" }
  ]);
  assert.deepEqual(C.listProviderNodes(null, []), []);
});

test("describeMihomoError 与 mihomoGet", async () => {
  const { code, message } = (() => {
    const err = new C.MihomoError("network error", "network");
    return { code: err.code, message: C.describeMihomoError(err) };
  })();
  assert.equal(code, "network");
  assert.match(message, /无法连接 Controller/);
  assert.match(C.describeMihomoError(new C.MihomoError("HTTP 401", "http", 401)), /Secret/);
  assert.match(C.describeMihomoError(new C.MihomoError("x", "json")), /无法解析/);
  assert.match(C.describeMihomoError(new C.MihomoError("x", "timeout")), /超时/);

  // 指向一个不存在的本机端口：应抛出 network 类错误，而不是挂起。
  await assert.rejects(
    C.mihomoGet({ controller: "http://127.0.0.1:1", secret: "" }, "/connections", 800),
    err => err instanceof C.MihomoError && (err.code === "network" || err.code === "timeout")
  );
});

// ------------------------------------------------------------------ 悬浮球与节点延迟

test("normalizeSettings：悬浮球设置的默认值与清洗", () => {
  const s = C.normalizeSettings({
    floatEnabled: false,
    floatMode: "minimal",
    floatSide: "left",
    floatY: "0.25",
    floatInterval: "0",
    floatTraffic: "total",
    floatAutoHide: -5,
    floatBlocklist: [" GitHub.com. ", "github.com", "", 42, "example.org"]
  });
  assert.equal(s.floatEnabled, false);
  assert.equal(s.floatMode, "minimal");
  assert.equal(s.floatSide, "left");
  assert.equal(s.floatY, 0.25);
  assert.equal(s.floatInterval, 0);
  assert.equal(s.floatTraffic, "total");
  assert.equal(s.floatAutoHide, 0);
  assert.deepEqual(s.floatBlocklist, ["github.com", "example.org"]);

  const odd = C.normalizeSettings({
    floatMode: "huge", floatSide: "up", floatY: "x", floatInterval: 10, floatTraffic: "x", floatBlocklist: "github.com"
  });
  assert.equal(odd.floatMode, "medium");
  assert.equal(odd.floatSide, "right");
  assert.equal(odd.floatY, C.DEFAULTS.floatY);
  assert.equal(odd.floatInterval, 1000);
  assert.equal(odd.floatTraffic, "rate");
  assert.deepEqual(odd.floatBlocklist, []);
  assert.equal(C.normalizeSettings({ floatY: 9 }).floatY, 1);
});

test("isFloatBlocked：域名本身和子域名都算，别的域名不算", () => {
  const list = ["github.com", "a.b.example.org"];
  assert.equal(C.isFloatBlocked("github.com", list), true);
  assert.equal(C.isFloatBlocked("gist.GitHub.com", list), true);
  assert.equal(C.isFloatBlocked("mygithub.com", list), false);
  assert.equal(C.isFloatBlocked("example.org", list), false);
  assert.equal(C.isFloatBlocked("x.a.b.example.org", list), true);
  assert.equal(C.isFloatBlocked("", list), false);
  assert.equal(C.isFloatBlocked("github.com", []), false);
  assert.equal(C.isFloatBlocked("github.com", "github.com"), false);
});

test("delaysFromProviders：取时间最新的一条，跳过没有记录的节点", () => {
  const data = {
    providers: {
      gw: {
        testUrl: "https://www.gstatic.com/generate_204",
        proxies: [
          { name: "A", history: [{ time: "2026-12-17T17:30:00+08:00", delay: 120 }, { time: "2026-12-17T17:35:00+08:00", delay: 173 }] },
          // 新的一条失败（0）：按时间取，不按数组顺序取。
          { name: "B", history: [{ time: "2026-12-17T17:40:00+08:00", delay: 0 }, { time: "2026-12-17T17:35:00+08:00", delay: 90 }] },
          { name: "C", history: [] },
          { name: "D", history: [{ time: "bad", delay: 50 }] }
        ]
      },
      other: {
        proxies: [
          { name: "A", history: [{ time: "2026-12-17T18:00:00+08:00", delay: 1 }] },
          { name: "E", history: [{ time: "2026-12-17T17:00:00+08:00", delay: 0 }] }
        ]
      }
    }
  };
  const map = C.delaysFromProviders(data);
  assert.deepEqual([...map.keys()].sort(), ["A", "B", "E"]);
  const a = map.get("A");
  assert.equal(a.ms, 173);
  assert.equal(a.at, Date.parse("2026-12-17T17:35:00+08:00"));
  assert.equal(a.provider, "gw");
  assert.equal(a.url, "https://www.gstatic.com/generate_204");
  assert.equal(map.get("B").ms, 0);
  assert.equal(map.get("E").provider, "other");
  assert.equal(map.get("E").url, "");
  assert.equal(C.delaysFromProviders(null).size, 0);
  assert.equal(C.delaysFromProviders({ providers: null }).size, 0);
});

test("delayTone / delayText / isDelayStale / delayNote", () => {
  const now = Date.parse("2026-12-17T18:00:00+08:00");
  const delay = (ms, minutesAgo, url = "") => ({ ms, at: now - minutesAgo * 60000, url });
  assert.equal(C.delayTone(null), "none");
  assert.equal(C.delayTone(delay(0, 1)), "poor");
  assert.equal(C.delayTone(delay(200, 1)), "good");
  assert.equal(C.delayTone(delay(300, 1)), "fair");
  assert.equal(C.delayTone(delay(401, 1)), "poor");
  assert.equal(C.delayText(null), "—");
  assert.equal(C.delayText(delay(173.4, 1)), "173 ms");
  assert.equal(C.delayText(delay(0, 1)), "超时");
  assert.equal(C.isDelayStale(delay(100, 3), now), false);
  assert.equal(C.isDelayStale(delay(100, 20), now), true);
  assert.equal(C.isDelayStale(null, now), false);
  assert.equal(C.delayNote(delay(100, 3, "https://www.gstatic.com/generate_204"), now), "3 分钟前测得 · www.gstatic.com");
  assert.equal(C.delayNote(delay(100, 0.2), now), "刚刚测得");
  assert.equal(C.delayNote(null, now), "");
});

test("rateBetween：差值除以间隔，间隔不合适或数据缺失时为 null", () => {
  const prev = { at: 1000, download: 1000, upload: 100 };
  assert.deepEqual(C.rateBetween(prev, { at: 3000, download: 5000, upload: 300 }), { down: 2000, up: 100 });
  assert.equal(C.rateBetween(prev, { at: 1400, download: 9000, upload: 300 }), null);   // 间隔太短
  assert.equal(C.rateBetween(prev, { at: 60000, download: 9000, upload: 300 }), null);  // 间隔太长
  assert.equal(C.rateBetween(prev, { at: 5000, download: 5000, upload: 300 }, 3000), null);
  assert.equal(C.rateBetween(null, { at: 3000, download: 1, upload: 1 }), null);
  assert.equal(C.rateBetween(prev, null), null);
  // 流量变小说明中间有连接结束，按 0 计
  assert.deepEqual(C.rateBetween(prev, { at: 3000, download: 500, upload: 50 }), { down: 0, up: 0 });
});

test("floatModel：各状态的图标、文字与地区码", () => {
  const now = Date.now();
  const connected = {
    state: "connected",
    leaf: "US-01",
    node: { kind: "proxy", code: "US", icon: "us" },
    delay: { ms: 100, at: now, url: "" }
  };
  assert.deepEqual(C.floatModel(connected, "", now), {
    tone: "ok", icon: "us", code: "", title: "US-01", note: "", muted: false, delay: connected.delay
  });

  // 地区没有国旗图标（通用地球）时才带地区码
  const generic = { state: "connected", leaf: "FI-01", node: { kind: "proxy", code: "FI", icon: "proxy" } };
  assert.equal(C.floatModel(generic, "").code, "FI");

  // 空闲但有最近一次观测：变淡并说明时间
  const idle = {
    state: "idle",
    delay: connected.delay,
    previous: { leaf: "JP-02", node: { kind: "proxy", code: "JP", icon: "jp" }, observedAt: now - 120000 }
  };
  const model = C.floatModel(idle, "", now);
  assert.equal(model.tone, "idle");
  assert.equal(model.icon, "jp");
  assert.equal(model.title, "JP-02");
  assert.equal(model.muted, true);
  assert.match(model.note, /2 分钟前/);
  assert.equal(model.delay, connected.delay);

  assert.equal(C.floatModel({ state: "idle" }, "", now).title, "暂无活动连接");
  assert.equal(C.floatModel({ state: "unsupported" }, "", now).title, "无法检测");
  assert.equal(C.floatModel(null, "", now).tone, "wait");
  assert.equal(C.floatModel(null, "", now).title, "检测中…");

  // Controller 的错误优先于其他状态
  const error = C.floatModel(connected, "无法连接 Controller", now);
  assert.equal(error.tone, "error");
  assert.equal(error.icon, "error");
  assert.equal(error.title, "连接失败");
  assert.equal(error.note, "无法连接 Controller");
});
