"use strict";

/*
 * Proxy Indicator — 共享的纯逻辑。
 * 被 background.js（importScripts）、popup.html、options.html（<script src>）和 test/common.test.js（require）使用。
 * 这里不出现任何 chrome.* 调用，所以可以用 Node 直接跑测试。
 */

const DEFAULTS = {
  controller: "http://127.0.0.1:9090",
  secret: "",
  popupInterval: 1500,      // 弹窗轮询间隔（毫秒）
  backgroundInterval: 30,   // 后台刷新间隔（秒），0 = 关闭
  badgeText: true,          // 工具栏图标是否叠加角标文字
  regionMappings: [],       // [{ pattern, region }]，靠前的优先
  floatEnabled: true,       // 在网页侧边显示悬浮球
  floatMode: "medium",      // medium = 两行信息条；minimal = 仅图标
  floatSide: "right",       // 贴左边还是贴右边
  floatY: 0.5,              // 垂直位置：可拖动范围里的比例（0 顶部，1 底部）
  floatInterval: 2000,      // 悬浮球刷新间隔（毫秒），0 = 跟随后台刷新
  floatTraffic: "rate",     // 第二行显示：rate = 网速；total = 累计流量
  floatAutoHide: 10,        // 闲置多少秒后贴边隐藏，0 = 不隐藏
  floatBlocklist: []        // 不显示悬浮球的域名，子域名一并生效
};

/*
 * 地区规则。icon 对应 icons/<icon>-<size>.png；界面用 PNG，不用 emoji（Windows 不渲染国旗 emoji）。
 *  - pattern：节点名里的文字，不区分大小写。
 *  - codes：两位 / 三位缩写，区分大小写（只认大写），避免把 in、it、my 这类小写英文单词当成国家码。
 *  - flag：emoji 国旗，单独优先判断。没有国旗图标的地区用通用地球图标，靠角标上的国家码区分。
 */
const REGIONS = [
  { code: "HK", name: "香港", flag: "\u{1F1ED}\u{1F1F0}", icon: "hk", pattern: /香港|hong.?kong|\bhk(g)?\b/i },
  { code: "US", name: "美国", flag: "\u{1F1FA}\u{1F1F8}", icon: "us", pattern: /美[国國西东東]|纽[约約]|洛杉[矶磯]|圣何塞|聖何塞|西雅[图圖]|硅谷|芝加哥|达拉斯|達拉斯|凤凰城|鳳凰城|united states|\busa?\b|\bnyc\b|\blax\b|\bsjc\b|\bord\b|\bdfw\b|\biad\b|america/i },
  { code: "JP", name: "日本", flag: "\u{1F1EF}\u{1F1F5}", icon: "jp", pattern: /日本|东京|東京|大阪|japan|\bjp(n)?\b|\bnrt\b|\bhnd\b|\btyo\b/i },
  { code: "SG", name: "新加坡", flag: "\u{1F1F8}\u{1F1EC}", icon: "sg", pattern: /新加坡|狮城|獅城|singapore|\bsg(p)?\b|\bsin\b/i },
  { code: "TW", name: "台湾", flag: "\u{1F1F9}\u{1F1FC}", icon: "tw", pattern: /台[湾灣北中]|taiwan|\btw(n)?\b|\btpe\b/i },
  { code: "UK", name: "英国", flag: "\u{1F1EC}\u{1F1E7}", icon: "uk", pattern: /英[国國]|伦敦|倫敦|united kingdom|\buk\b|\bgbr?\b|\blhr\b|\blon\b/i },
  { code: "DE", name: "德国", flag: "\u{1F1E9}\u{1F1EA}", icon: "de", pattern: /德[国國]|法兰克福|germany|\bde(u)?\b|\bmuc\b/i },
  { code: "KR", name: "韩国", flag: "\u{1F1F0}\u{1F1F7}", icon: "kr", pattern: /韩|韓|首[尔爾]|釜山|seoul|korea|\bkr\b|\bkor\b|\bicn\b/i },
  { code: "CA", name: "加拿大", flag: "\u{1F1E8}\u{1F1E6}", icon: "ca", pattern: /加拿大|渥太[华華]|多伦多|多倫多|canada|\bca\b|\byyz\b|\byvr\b/i },
  { code: "FR", name: "法国", flag: "\u{1F1EB}\u{1F1F7}", icon: "fr", pattern: /法[国國]|巴黎|france|\bfr\b|\bcdg\b|\bpar\b/i },
  { code: "AU", name: "澳大利亚", flag: "\u{1F1E6}\u{1F1FA}", icon: "au", pattern: /澳大利[亚亞]|澳洲|悉尼|australia|\bau(s)?\b|\bsyd\b/i },

  // 以下地区没有专属国旗图标：工具栏显示地球图标，靠角标上的国家码区分。
  { code: "NL", name: "荷兰", flag: "\u{1F1F3}\u{1F1F1}", icon: "proxy", pattern: /荷兰|荷蘭|阿姆斯特丹|netherlands|amsterdam|\bams\b/i, codes: /\bNL\b/ },
  { code: "FI", name: "芬兰", flag: "\u{1F1EB}\u{1F1EE}", icon: "proxy", pattern: /芬兰|芬蘭|finland|helsinki|\bhel\b/i, codes: /\bFI\b/ },
  { code: "CH", name: "瑞士", flag: "\u{1F1E8}\u{1F1ED}", icon: "proxy", pattern: /瑞士|switzerland|zurich|苏黎世|蘇黎世/i, codes: /\bCH\b/ },
  { code: "IT", name: "意大利", flag: "\u{1F1EE}\u{1F1F9}", icon: "proxy", pattern: /意大利|italy|italia|milan|米兰|米蘭|\bmil\b/i, codes: /\bIT\b/ },
  { code: "SE", name: "瑞典", flag: "\u{1F1F8}\u{1F1EA}", icon: "proxy", pattern: /瑞典|sweden|stockholm|斯德哥尔摩|斯德哥爾摩|\barn\b/i, codes: /\bSE\b/ },
  { code: "TR", name: "土耳其", flag: "\u{1F1F9}\u{1F1F7}", icon: "proxy", pattern: /土耳其|turkey|türkiye|伊斯坦布尔|伊斯坦堡|\bist\b/i, codes: /\bTR\b/ },
  { code: "RU", name: "俄罗斯", flag: "\u{1F1F7}\u{1F1FA}", icon: "proxy", pattern: /俄罗斯|俄羅斯|russia|moscow|莫斯科|\bmow\b/i, codes: /\bRU\b/ },
  { code: "AE", name: "阿联酋", flag: "\u{1F1E6}\u{1F1EA}", icon: "proxy", pattern: /阿联酋|阿聯酋|迪拜|杜拜|united arab emirates|dubai|\buae\b|\bdxb\b/i, codes: /\bAE\b/ },
  { code: "IN", name: "印度", flag: "\u{1F1EE}\u{1F1F3}", icon: "proxy", pattern: /印度(?![尼西])|india|mumbai|孟买|孟買|\bbom\b/i, codes: /\bIN\b/ },
  { code: "ID", name: "印度尼西亚", flag: "\u{1F1EE}\u{1F1E9}", icon: "proxy", pattern: /印尼|印度尼[西亚]|印度尼[西亞]|indonesia|jakarta|雅加达|雅加達/i, codes: /\bID\b/ },
  { code: "MY", name: "马来西亚", flag: "\u{1F1F2}\u{1F1FE}", icon: "proxy", pattern: /马来西亚|馬來西亞|malaysia|吉隆坡|kuala lumpur|\bkul\b/i, codes: /\bMY\b/ },
  { code: "TH", name: "泰国", flag: "\u{1F1F9}\u{1F1ED}", icon: "proxy", pattern: /泰国|泰國|thailand|曼谷|bangkok|\bbkk\b/i, codes: /\bTH\b/ },
  { code: "VN", name: "越南", flag: "\u{1F1FB}\u{1F1F3}", icon: "proxy", pattern: /越南|vietnam|河内|河內|胡志明|hanoi|\bsgn\b/i, codes: /\bVN\b/ },
  { code: "PH", name: "菲律宾", flag: "\u{1F1F5}\u{1F1ED}", icon: "proxy", pattern: /菲律宾|菲律賓|philippines|马尼拉|馬尼拉|manila|\bmnl\b/i, codes: /\bPH\b/ },
  { code: "BR", name: "巴西", flag: "\u{1F1E7}\u{1F1F7}", icon: "proxy", pattern: /巴西|brazil|圣保罗|聖保羅|s[aã]o paulo|\bgru\b/i, codes: /\bBR\b/ },
  { code: "AR", name: "阿根廷", flag: "\u{1F1E6}\u{1F1F7}", icon: "proxy", pattern: /阿根廷|argentina|buenos aires|布宜诺斯|布宜諾斯|\beze\b/i, codes: /\bAR\b/ }
];

const REGION_BY_CODE = new Map(REGIONS.map(region => [region.code, region]));

// /proxies 里策略组的 type。
const GROUP_TYPES = new Set(["Selector", "URLTest", "Fallback", "LoadBalance", "Relay", "Smart"]);
// 内置出站的 type 与名字。它们不是策略组，但也不该被当成“节点”。
const BUILTIN_TYPES = new Set(["Direct", "Reject", "RejectDrop", "Pass", "PassRule", "Compatible"]);
const BUILTIN_NAMES = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "PASS-RULES", "COMPATIBLE", "GLOBAL"]);

const NODE_UNKNOWN = Object.freeze({
  kind: "unknown", code: "", name: "", flag: "\u{1F310}", icon: "idle", leaf: "", inferred: false, source: ""
});
const NODE_GENERIC = Object.freeze({
  kind: "proxy", code: "", name: "", flag: "\u{1F310}", icon: "proxy", leaf: "", inferred: false, source: ""
});

const BADGE_COLORS = {
  region: [43, 54, 72, 255],
  direct: [21, 155, 104, 255],
  reject: [217, 75, 75, 255],
  vpn: [57, 120, 232, 255]
};

const WEB_URL = /^https?:\/\//i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

// ---------------------------------------------------------------- 设置

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const mappings = Array.isArray(src.regionMappings)
    ? src.regionMappings
        .filter(item => item && typeof item.pattern === "string" && item.pattern.trim() && REGION_BY_CODE.has(item.region))
        .map(item => ({ pattern: item.pattern.trim(), region: item.region }))
    : [];
  return {
    controller: typeof src.controller === "string" && src.controller ? src.controller : DEFAULTS.controller,
    secret: typeof src.secret === "string" ? src.secret : "",
    popupInterval: clampNumber(src.popupInterval, 500, 10000, DEFAULTS.popupInterval),
    backgroundInterval: clampNumber(src.backgroundInterval, 0, 3600, DEFAULTS.backgroundInterval),
    badgeText: src.badgeText !== false,
    regionMappings: mappings,
    floatEnabled: src.floatEnabled !== false,
    floatMode: src.floatMode === "minimal" ? "minimal" : "medium",
    floatSide: src.floatSide === "left" ? "left" : "right",
    floatY: clampNumber(src.floatY, 0, 1, DEFAULTS.floatY),
    floatInterval: src.floatInterval === 0 || src.floatInterval === "0"
      ? 0
      : clampNumber(src.floatInterval, 1000, 60000, DEFAULTS.floatInterval),
    floatTraffic: src.floatTraffic === "total" ? "total" : "rate",
    floatAutoHide: clampNumber(src.floatAutoHide, 0, 600, DEFAULTS.floatAutoHide),
    floatBlocklist: normalizeBlocklist(src.floatBlocklist)
  };
}

/** 校验 Controller 地址：只接受本机回环地址。返回 { ok, value } 或 { ok, message }。 */
function validateController(value) {
  let text = String(value ?? "").trim().replace(/\/+$/, "");
  if (!text) return { ok: false, message: "请填写 Controller 地址" };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  const match = /^https?:\/\/(127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i.exec(text);
  if (!match) return { ok: false, message: "为安全起见，只允许本机地址（127.0.0.1 或 localhost）。" };
  const port = match[2] ? Number(match[2]) : null;
  if (port !== null && (port < 1 || port > 65535)) return { ok: false, message: "端口无效。" };
  return { ok: true, value: text };
}

// ---------------------------------------------------------------- 主机名

/** 从 URL 取小写主机名；解析失败返回空串。 */
function hostOf(url) {
  try { return new URL(String(url)).hostname.toLowerCase(); } catch { return ""; }
}

function isWebUrl(url) {
  return WEB_URL.test(String(url || ""));
}

function isIp(host) {
  const text = String(host || "").replace(/^\[|\]$/g, "");
  return IPV4.test(text) || (/^[0-9a-f:]+$/i.test(text) && text.includes(":"));
}

/** 取主机名：去掉端口与方括号，转小写。 */
function normalizeHost(value) {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return "";
  if (text.startsWith("[")) {
    const end = text.indexOf("]");
    return end === -1 ? text : text.slice(0, end + 1);
  }
  if ((text.match(/:/g) || []).length > 1) return text; // 裸 IPv6
  const colon = text.indexOf(":");
  return colon === -1 ? text : text.slice(0, colon);
}

// ---------------------------------------------------------------- 节点识别

function regionHit(region, source) {
  return { code: region.code, name: region.name, flag: region.flag, icon: region.icon, source };
}

/**
 * 识别一段文字对应的地区。顺序：手动映射（子串，忽略大小写）→ emoji 国旗 → 文字规则。
 * emoji 国旗比文字可靠，所以优先；其余按命中位置排序，最靠前的地区优先（节点名开头的地区通常是出口）。
 * 返回 { code, name, flag, icon, source } 或 null。
 */
function detectRegion(text, mappings) {
  const value = String(text ?? "");
  if (!value) return null;

  if (Array.isArray(mappings)) {
    const lower = value.toLowerCase();
    for (const item of mappings) {
      if (!item || typeof item.pattern !== "string" || !item.pattern) continue;
      const region = REGION_BY_CODE.get(item.region);
      if (region && lower.includes(item.pattern.toLowerCase())) return regionHit(region, "manual");
    }
  }

  for (const region of REGIONS) {
    if (value.includes(region.flag)) return regionHit(region, "emoji");
  }

  let best = null;
  let bestIndex = Infinity;
  for (const region of REGIONS) {
    const text = region.pattern.exec(value);
    const code = region.codes ? region.codes.exec(value) : null;
    const index = Math.min(text ? text.index : Infinity, code ? code.index : Infinity);
    if (index < bestIndex) {
      best = region;
      bestIndex = index;
    }
  }
  return best ? regionHit(best, "text") : null;
}

/**
 * 取链路里的实际节点。Mihomo 的 chains 顺序是 [实际节点, 内层策略组, 外层策略组, …]，
 * 所以取第一个既不是策略组、也不是内置项的元素。
 */
function getLeaf(chains, groupNames) {
  const list = Array.isArray(chains) ? chains : [];
  for (let i = 0; i < list.length; i++) {
    const name = list[i];
    if (typeof name !== "string" || !name) continue;
    if (groupNames && groupNames.has && groupNames.has(name)) continue;
    if (/^global$/i.test(name) && i < list.length - 1) continue;
    return name;
  }
  return "";
}

function isBuiltinOutbound(name) {
  return typeof name === "string" && BUILTIN_NAMES.has(name.toUpperCase());
}

/**
 * 判定一条链路的节点。
 * 1. 实际节点是 DIRECT / REJECT 才算直连 / 拦截（名字里带 Direct 的节点不算）。
 * 2. 地区只在实际节点上识别；识别不出才回退到策略组名，并标记 inferred。
 */
function classifyNode(chains, groupNames, mappings) {
  const list = Array.isArray(chains) ? chains.filter(name => typeof name === "string" && name) : [];
  const leaf = getLeaf(list, groupNames);
  if (!leaf) return { ...NODE_UNKNOWN };

  const upper = leaf.toUpperCase();
  if (upper === "DIRECT") {
    return { kind: "direct", code: "DIR", name: "直接连接", flag: "↗", icon: "direct", leaf, inferred: false, source: "" };
  }
  if (upper === "REJECT" || upper === "REJECT-DROP") {
    return { kind: "reject", code: "REJ", name: "已拦截", flag: "⛔", icon: "error", leaf, inferred: false, source: "" };
  }

  const own = detectRegion(leaf, mappings);
  if (own) return { kind: "proxy", ...own, leaf, inferred: false };

  for (const group of list) {
    if (group === leaf) continue;
    const hit = detectRegion(group, mappings);
    if (hit) return { kind: "proxy", ...hit, leaf, inferred: true };
  }

  return { ...NODE_GENERIC, leaf };
}

/** 工具栏角标：{ text, color }。text 为空串表示不显示。 */
function badgeOf(node) {
  if (!node) return { text: "", color: BADGE_COLORS.region };
  if (node.kind === "direct") return { text: "DIR", color: BADGE_COLORS.direct };
  if (node.kind === "reject") return { text: "REJ", color: BADGE_COLORS.reject };
  if (node.kind === "proxy") return node.code
    ? { text: node.code, color: BADGE_COLORS.region }
    : { text: "VPN", color: BADGE_COLORS.vpn };
  return { text: "", color: BADGE_COLORS.region };
}

/** 链路自上而下展示：策略组 → … → 实际节点。 */
function formatChain(chains) {
  return (Array.isArray(chains) ? chains : []).slice().reverse().join(" › ");
}

function groupNamesFromProxies(data) {
  const proxies = data && data.proxies && typeof data.proxies === "object" ? data.proxies : {};
  return Object.values(proxies)
    .filter(proxy => proxy && GROUP_TYPES.has(proxy.type))
    .map(proxy => proxy.name)
    .filter(name => typeof name === "string" && name);
}

/** 从 /providers/proxies 列出真实节点（排除策略组与内置项），并带上当前识别结果。 */
function listProviderNodes(data, mappings) {
  const providers = data && data.providers && typeof data.providers === "object" ? data.providers : {};
  const seen = new Set();
  const nodes = [];
  for (const [providerName, provider] of Object.entries(providers)) {
    const proxies = Array.isArray(provider && provider.proxies) ? provider.proxies : [];
    for (const proxy of proxies) {
      const name = proxy && proxy.name;
      if (typeof name !== "string" || !name) continue;
      if (GROUP_TYPES.has(proxy.type) || BUILTIN_TYPES.has(proxy.type) || isBuiltinOutbound(name)) continue;
      if (seen.has(name)) continue;
      seen.add(name);
      const region = detectRegion(name, mappings);
      nodes.push({ name, provider: providerName, code: region ? region.code : "" });
    }
  }
  return nodes.sort((a, b) => (a.code ? 1 : 0) - (b.code ? 1 : 0) || a.name.localeCompare(b.name, "zh-Hans-CN"));
}

// ---------------------------------------------------------------- 连接

function inboundKind(metadata) {
  const name = String(metadata.inboundName || "").toUpperCase();
  const type = String(metadata.type || "").toUpperCase();
  if (type === "TUN" || type === "TPROXY" || type === "REDIR" || name.includes("TUN")) return "tun";
  if (type === "INNER") return "inner";
  return "proxy";
}

/**
 * 把 /connections 的返回值整理成连接数组 + 按主机名的索引。
 * ctx = { groupNames: Set<string>, mappings: [] }
 */
function normalizeConnections(snapshot, ctx = {}) {
  const list = snapshot && Array.isArray(snapshot.connections) ? snapshot.connections : [];
  const groupNames = ctx.groupNames || null;
  const mappings = Array.isArray(ctx.mappings) ? ctx.mappings : [];
  const conns = [];
  const byHost = new Map();

  for (const raw of list) {
    const meta = raw && raw.metadata ? raw.metadata : {};
    const chains = Array.isArray(raw.chains) ? raw.chains : [];
    const node = classifyNode(chains, groupNames, mappings);

    let host = normalizeHost(meta.host);
    if (!host) host = normalizeHost(meta.sniffHost);
    const remote = normalizeHost(meta.remoteDestination);

    const conn = {
      id: String((raw && raw.id) || ""),
      host,
      hostIsIp: isIp(host),
      // 代理连接的目标 IP 由节点远程解析，本机拿不到，所以 ip 只在直连时有值。
      ip: node.kind === "direct" ? String(meta.destinationIP || remote || "") : "",
      remoteResolved: node.kind === "proxy",
      port: String(meta.destinationPort || ""),
      network: String(meta.network || "").toLowerCase(),
      dnsMode: String(meta.dnsMode || ""),
      inbound: inboundKind(meta),
      inboundName: String(meta.inboundName || ""),
      inboundType: String(meta.type || ""),
      sniffHost: meta.sniffHost && normalizeHost(meta.sniffHost) !== host ? String(meta.sniffHost) : "",
      rule: String((raw && raw.rule) || ""),
      rulePayload: String((raw && raw.rulePayload) || ""),
      chains,
      leaf: node.leaf,
      node,
      // remoteDestination 对代理连接是节点的入口 IP，对直连连接就是目标 IP。
      nodeEntryIp: node.kind === "proxy" ? remote : "",
      download: Number(raw && raw.download) || 0,
      upload: Number(raw && raw.upload) || 0,
      start: Number.isFinite(Date.parse(raw && raw.start)) ? Date.parse(raw.start) : 0,
      tabIds: [],
      browser: false
    };
    conns.push(conn);
    if (host) {
      const bucket = byHost.get(host);
      if (bucket) bucket.push(conn);
      else byHost.set(host, [conn]);
    }
  }
  return { conns, byHost };
}

/**
 * 把连接归属到标签页。
 * tabHosts[tabId] 是该标签页请求过的主机名集合；标签页自身的主机名也会并入（页面没发请求也能归属）。
 * 返回 { byTab: Map<tabId, Conn[]> }，同时给每条连接填上 tabIds 与 browser。
 */
function attributeConnections(conns, byHost, tabHosts, tabs) {
  const byTab = new Map();
  for (const conn of conns) {
    conn.tabIds = [];
    conn.browser = false;
  }
  for (const tab of tabs || []) {
    const tabId = tab && (tab.id ?? tab.tabId);
    if (tabId === undefined || tabId === null || tabId < 0) continue;
    const keys = new Set();
    const hosts = tabHosts ? tabHosts[tabId] : null;
    if (hosts && typeof hosts === "object") for (const key of Object.keys(hosts)) keys.add(key);
    if (isWebUrl(tab.url)) {
      const own = tab.host || hostOf(tab.url);
      if (own) keys.add(own);
    }
    const mine = [];
    for (const key of keys) {
      for (const conn of byHost.get(key) || []) {
        conn.tabIds.push(tabId);
        conn.browser = true;
        mine.push(conn);
      }
    }
    byTab.set(tabId, mine);
  }
  return { byTab };
}

/** 主连接：与标签页主机名相同的连接里下载量最大的；没有则全部归属连接里下载量最大的。 */
function pickPrimary(mine, host) {
  let pool = mine.filter(conn => conn.host === host);
  if (!pool.length) pool = mine;
  let best = null;
  for (const conn of pool) {
    if (!best || conn.download > best.download || (conn.download === best.download && conn.start > best.start)) best = conn;
  }
  return best;
}

/** 把归属到某个标签页的连接汇总成摘要。 */
function summarizeTab(tab, mine, lastResults) {
  const url = (tab && tab.url) || "";
  const supported = isWebUrl(url);
  const host = supported ? hostOf(url) : "";
  const summary = {
    tabId: tab ? (tab.id ?? tab.tabId) : undefined,
    windowId: tab ? tab.windowId : undefined,
    index: tab ? tab.index : undefined,
    title: (tab && tab.title) || "",
    url,
    favIconUrl: (tab && tab.favIconUrl) || "",
    host,
    state: supported ? "idle" : "unsupported",
    leaf: "",
    node: null,
    chains: [],
    rule: "",
    rulePayload: "",
    activeCount: 0,
    nodes: [],
    nodeCount: 0,
    download: 0,
    upload: 0,
    previous: null
  };
  if (!supported) return summary;
  if (!mine || !mine.length) {
    summary.previous = (lastResults && lastResults[host]) || null;
    return summary;
  }

  const primary = pickPrimary(mine, host);
  const byLeaf = new Map();
  for (const conn of mine) {
    summary.download += conn.download;
    summary.upload += conn.upload;
    const entry = byLeaf.get(conn.leaf) || { leaf: conn.leaf, node: conn.node, count: 0, download: 0 };
    entry.count += 1;
    entry.download += conn.download;
    byLeaf.set(conn.leaf, entry);
  }
  const nodes = [...byLeaf.values()].sort((a, b) => b.download - a.download || a.leaf.localeCompare(b.leaf, "zh-Hans-CN"));

  return {
    ...summary,
    state: "connected",
    leaf: primary.leaf,
    node: primary.node,
    chains: primary.chains,
    rule: primary.rule,
    rulePayload: primary.rulePayload,
    activeCount: mine.length,
    nodes: nodes.slice(0, 4),
    nodeCount: nodes.length
  };
}

// ---------------------------------------------------------------- 最近一次观测

function resultSignature(info) {
  return [info.leaf, info.rule, info.rulePayload, ...(info.chains || [])].join("\u0000");
}

const LAST_RESULTS_MAX = 200;

/**
 * 记录某个主机最近一次被观测到的节点。
 * 节点 / 链路 / 规则变化时写入；没变化时最多每分钟刷新一次时间戳。返回是否有改动。
 */
function touchLastResult(lastResults, info, now = Date.now()) {
  const signature = resultSignature(info);
  const previous = lastResults[info.host];
  if (previous && previous.sig === signature) {
    if (now - previous.observedAt >= 60000) {
      previous.observedAt = now;
      return true;
    }
    return false;
  }
  lastResults[info.host] = {
    host: info.host,
    sig: signature,
    leaf: info.leaf,
    node: info.node,
    chains: info.chains,
    rule: info.rule,
    rulePayload: info.rulePayload,
    observedAt: now
  };
  const hosts = Object.keys(lastResults);
  if (hosts.length > LAST_RESULTS_MAX) {
    hosts
      .sort((a, b) => lastResults[a].observedAt - lastResults[b].observedAt)
      .slice(0, hosts.length - LAST_RESULTS_MAX)
      .forEach(host => { delete lastResults[host]; });
  }
  return true;
}

// ---------------------------------------------------------------- DNS

function dnsQueryPath(host, type) {
  return `/dns/query?name=${encodeURIComponent(host)}&type=${type}`;
}

/** 解析 /dns/query 的返回值。 */
function parseDnsAnswer(message) {
  const status = Number(message && message.Status);
  if (status === 3) return { state: "nxdomain", ips: [] };
  if (status !== 0) return { state: "error", ips: [] };

  const ips = [];
  const answers = message && Array.isArray(message.Answer) ? message.Answer : [];
  for (const answer of answers) {
    if (!answer || (answer.type !== 1 && answer.type !== 28) || typeof answer.data !== "string") continue;
    ips.push({ ip: answer.data.replace(/\.$/, ""), ttl: Number(answer.TTL) || 0, type: answer.type === 1 ? "A" : "AAAA" });
  }
  return { state: ips.length ? "ok" : "empty", ips };
}

// ---------------------------------------------------------------- 格式化

function formatBytes(value) {
  const n = Number(value) || 0;
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let x = n / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return `${x >= 100 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
}

function formatElapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} 小时 ${minutes % 60} 分钟` : `${hours} 小时`;
  return hours % 24 ? `${Math.floor(hours / 24)} 天 ${hours % 24} 小时` : `${Math.floor(hours / 24)} 天`;
}

function formatRelative(timestamp, now = Date.now()) {
  const diff = now - Number(timestamp);
  if (!Number.isFinite(diff) || diff < 45000) return "刚刚";
  const minutes = Math.round(diff / 60000);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

function formatClock(timestamp) {
  if (!timestamp) return "";
  const d = new Date(timestamp);
  const pad = n => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// ---------------------------------------------------------------- 悬浮球与节点延迟

/** 清洗“不显示悬浮球的域名”列表：去空白、转小写、去掉末尾的点、去重、丢掉空项。 */
function normalizeBlocklist(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (typeof item !== "string") continue;
    const host = item.trim().toLowerCase().replace(/\.+$/, "");
    if (host && !out.includes(host)) out.push(host);
  }
  return out;
}

/** 某个主机是否在屏蔽列表里：完全相同，或者是列表里某个域名的子域名。 */
function isFloatBlocked(host, list) {
  const target = normalizeHost(host);
  if (!target) return false;
  return (Array.isArray(list) ? list : []).some(item => {
    const entry = normalizeHost(item);
    return !!entry && (target === entry || target.endsWith(`.${entry}`));
  });
}

const DELAY_STALE_MS = 15 * 60000;

/**
 * 从 /providers/proxies 的返回里整理每个节点最近一次健康检查的延迟。
 * 返回 Map（节点名 → { ms, at, url, provider }）：ms 为 0 表示最近一次失败或超时；没有检测记录的节点不出现。
 * 订阅里的节点不能用 /proxies/{名字} 查询或测速，只能走这里和 provider 下的单节点健康检查接口。
 */
function delaysFromProviders(data) {
  const map = new Map();
  const providers = data && data.providers && typeof data.providers === "object" ? data.providers : {};
  for (const [provider, group] of Object.entries(providers)) {
    const list = group && Array.isArray(group.proxies) ? group.proxies : [];
    for (const proxy of list) {
      const history = proxy && Array.isArray(proxy.history) ? proxy.history : [];
      if (!history.length || !proxy.name || map.has(proxy.name)) continue;
      let latest = null;
      for (const item of history) {
        // 不假设接口按时间排序，取时间最新的一条。
        const at = item ? Date.parse(item.time) : NaN;
        if (!Number.isFinite(at)) continue;
        if (!latest || at > latest.at) latest = { ms: Number(item.delay) || 0, at };
      }
      if (latest) map.set(proxy.name, { ...latest, url: group.testUrl || "", provider });
    }
  }
  return map;
}

/** 延迟的颜色档：good / fair / poor / none（没有记录）。0 表示最近一次测试失败或超时。 */
function delayTone(delay) {
  if (!delay || !Number.isFinite(delay.ms)) return "none";
  if (delay.ms <= 0) return "poor";
  if (delay.ms <= 200) return "good";
  if (delay.ms <= 400) return "fair";
  return "poor";
}

function delayText(delay) {
  if (!delay || !Number.isFinite(delay.ms)) return "—";
  return delay.ms > 0 ? `${Math.round(delay.ms)} ms` : "超时";
}

/** 延迟是否太旧（超过 15 分钟）。太旧时照常显示数值，但不再按数值着色。 */
function isDelayStale(delay, now = Date.now()) {
  return !!(delay && Number.isFinite(delay.at) && now - delay.at > DELAY_STALE_MS);
}

/** 延迟的补充说明，例如“3 分钟前测得 · www.gstatic.com”。没有记录时返回空串。 */
function delayNote(delay, now = Date.now()) {
  if (!delay || !Number.isFinite(delay.ms)) return "";
  const parts = [`${formatRelative(delay.at, now)}测得`];
  const host = hostOf(delay.url);
  if (host) parts.push(host);
  return parts.join(" · ");
}

/**
 * 由相邻两次的流量累计值算网速（字节 / 秒）。prev / next 形如 { at, download, upload }。
 * 两次的间隔短于 0.5 秒或长于 maxGapMs 时返回 null（此时差值没有意义）。
 */
function rateBetween(prev, next, maxGapMs = 10000) {
  if (!prev || !next) return null;
  const gap = (Number(next.at) - Number(prev.at)) / 1000;
  if (!Number.isFinite(gap) || gap < 0.5 || gap > maxGapMs / 1000) return null;
  const down = Number(next.download) - Number(prev.download);
  const up = Number(next.upload) - Number(prev.upload);
  if (!Number.isFinite(down) || !Number.isFinite(up)) return null;
  // 流量只会增加；变小说明中间有连接结束，按 0 计。
  return { down: Math.max(0, down) / gap, up: Math.max(0, up) / gap };
}

/**
 * 悬浮球要显示的内容。tab 是后台给的标签页摘要（float 视图），apiError 是 Controller 的错误信息。
 * tone：ok / idle / error / wait。muted 表示内容是“最近一次观测”，应当变淡。
 * code 只在地区没有国旗图标（通用地球）时才有值，用来区分不同地区。
 */
function floatModel(tab, apiError, now = Date.now()) {
  const none = { tone: "idle", icon: "idle", code: "", title: "", note: "", muted: false, delay: null };
  if (apiError) {
    return { ...none, tone: "error", icon: "error", title: "连接失败", note: String(apiError) };
  }
  if (!tab) return { ...none, tone: "wait", title: "检测中…" };
  if (tab.state === "connected") {
    const node = tab.node || {};
    return {
      ...none,
      tone: "ok",
      icon: node.icon || "proxy",
      code: node.icon === "proxy" ? (node.code || "") : "",
      title: tab.leaf || "未知节点",
      delay: tab.delay || null
    };
  }
  if (tab.state === "idle" && tab.previous) {
    const previous = tab.previous;
    const node = previous.node || {};
    return {
      ...none,
      icon: node.icon || "proxy",
      code: node.icon === "proxy" ? (node.code || "") : "",
      title: previous.leaf || "暂无活动连接",
      note: `暂无活动连接 · 最近一次观测 ${formatRelative(previous.observedAt, now)}`,
      muted: true,
      delay: tab.delay || null
    };
  }
  if (tab.state === "idle") return { ...none, title: "暂无活动连接" };
  return { ...none, title: "无法检测" };
}

// ---------------------------------------------------------------- Controller 请求

class MihomoError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = "MihomoError";
    this.code = code;
    this.status = status;
  }
}

/** 向 Controller 发 GET 请求并解析 JSON。失败时抛出带 code 的 MihomoError。 */
async function mihomoGet(settings, path, timeoutMs = 2500) {
  const base = String((settings && settings.controller) || DEFAULTS.controller).replace(/\/+$/, "");
  const headers = {};
  if (settings && settings.secret) headers.Authorization = `Bearer ${settings.secret}`;

  let response;
  try {
    response = await fetch(base + path, { headers, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const timeout = error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new MihomoError(timeout ? "timeout" : "network error", timeout ? "timeout" : "network");
  }
  if (!response.ok) throw new MihomoError(`HTTP ${response.status}`, "http", response.status);
  try {
    return await response.json();
  } catch {
    throw new MihomoError("invalid json", "json");
  }
}

/** 把 Controller 请求的错误翻译成给用户看的中文。 */
function describeMihomoError(error) {
  if (!error) return "未知错误";
  if (error.code === "http") {
    return error.status === 401
      ? "Controller 拒绝访问（HTTP 401），请检查 Secret"
      : `Controller 返回 HTTP ${error.status}`;
  }
  if (error.code === "json") return "Controller 返回了无法解析的内容，请确认地址指向 Mihomo External Controller";
  if (error.code === "timeout") return "连接 Controller 超时";
  if (error.code === "network") return "无法连接 Controller，请确认 FlClash / Mihomo 正在运行，且地址与端口正确";
  return String(error.message || "未知错误");
}

if (typeof module === "object" && module.exports) {
  module.exports = {
    DEFAULTS, REGIONS, REGION_BY_CODE, GROUP_TYPES, BUILTIN_TYPES, BUILTIN_NAMES, BADGE_COLORS,
    normalizeSettings, validateController,
    hostOf, isWebUrl, isIp, normalizeHost,
    detectRegion, getLeaf, isBuiltinOutbound, classifyNode, badgeOf, formatChain, groupNamesFromProxies, listProviderNodes,
    normalizeConnections, attributeConnections, pickPrimary, summarizeTab,
    resultSignature, touchLastResult,
    dnsQueryPath, parseDnsAnswer,
    formatBytes, formatElapsed, formatRelative, formatClock,
    normalizeBlocklist, isFloatBlocked, delaysFromProviders,
    delayTone, delayText, isDelayStale, delayNote, rateBetween, floatModel,
    MihomoError, mihomoGet, describeMihomoError
  };
}
