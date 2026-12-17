"use strict";

importScripts("common.js");

/*
 * Proxy Indicator — Service Worker。
 * 职责：持久化状态、记录每个标签页请求过的主机名、把 /connections 归属到标签页、
 *       维护所有标签页的工具栏图标 / 角标、按 alarms 定时刷新、响应弹窗和悬浮球的消息。
 *
 * 注意：定时器每 30 秒就会唤醒一次 Worker，内存态每轮都会丢，需要跨 Worker 存活的数据都放在 state 里。
 *       （页面可见时悬浮球每 2 秒请求一次，Worker 实际上不会休眠；但不能依赖这一点。）
 */

const ALARM_NAME = "pi-refresh";
const STATE_KEY = "state";
const SNAPSHOT_TTL_MS = 1000;          // /connections 快照的复用时间
const GROUPS_TTL_MS = 5 * 60 * 1000;   // /proxies 策略组名的缓存时间
const DELAYS_TTL_MS = 60 * 1000;       // /providers/proxies 节点延迟表的缓存时间
const DELAYS_RETRY_MS = 10 * 1000;     // 延迟表取不到时多久再试
const DELAY_TEST_URL = "https://www.gstatic.com/generate_204"; // 主动测速在订阅没有给出测试地址时使用
const DELAY_TEST_TIMEOUT_MS = 5000;    // 主动测速留给节点的毫秒数
const NAV_RECHECK_DELAYS = [700, 1600]; // 页面加载完成后的补查（毫秒）
const URL_RECHECK_DELAY = 300;
const FLUSH_DELAY_MS = 2000;
const API_DOWN_MS = 2000;
const DNS_ERROR_TTL_MS = 5000;
const TAB_HOSTS_MAX = 300;
const WEB_FILTER = { urls: ["http://*/*", "https://*/*"] };
const IDLE_TITLE = "Proxy Indicator";

// ---- 每个 Worker 生命周期内重建的内存态 ----
let readyPromise = null;
let state = null;                       // storage.session 里 STATE_KEY 的内存镜像
let stateDirty = false;
let flushTimer = null;
let settings = { ...DEFAULTS };
let groupNames = new Set();             // 策略组名；用来从 chains 里找出实际节点
let snapshot = { at: 0, data: null, pending: false, promise: null };
let cycleInFlight = null;
let apiDownUntil = 0;
const pendingHosts = [];                // state 尚未加载完时收到的请求记录
const navSeq = new Map();               // tabId → 导航序号，用来丢弃过期的解析结果
const dnsCache = new Map();             // host → { expires, result } 或 { expires, error }
const dnsPending = new Map();           // host → 进行中的查询
let delayCache = null;                  // { at, map }：map = Map(节点名 → { ms, at, url, provider })
const delayTests = new Map();           // 节点名 → 进行中的主动测速

// ================================================================ 状态存储

function emptyState() {
  return { v: 1, lastResults: {}, tabHosts: {}, groups: null, applied: {} };
}

async function loadState() {
  state = emptyState();
  if (!chrome.storage || !chrome.storage.session) return;
  try {
    const stored = (await chrome.storage.session.get(STATE_KEY))[STATE_KEY];
    if (!stored || typeof stored !== "object") return;
    if (stored.lastResults && typeof stored.lastResults === "object") state.lastResults = stored.lastResults;
    if (stored.tabHosts && typeof stored.tabHosts === "object") state.tabHosts = stored.tabHosts;
    if (stored.applied && typeof stored.applied === "object") state.applied = stored.applied;
    if (stored.groups && Array.isArray(stored.groups.names)) state.groups = stored.groups;
  } catch (error) {
    console.warn("[proxy-indicator] 读取 session 状态失败", error);
  }
}

function markDirty() {
  stateDirty = true;
  if (flushTimer !== null) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flushState();
  }, FLUSH_DELAY_MS);
}

async function flushState() {
  if (!stateDirty || !state) return;
  stateDirty = false;
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  try {
    await chrome.storage.session.set({ [STATE_KEY]: state });
  } catch (error) {
    // 配额不足等情况：内存里的状态仍然可用，下次有改动会再试。
    console.warn("[proxy-indicator] 写入 session 状态失败", error);
  }
}

// ================================================================ 设置

async function loadSettings() {
  try {
    settings = normalizeSettings(await chrome.storage.local.get(DEFAULTS));
  } catch (error) {
    settings = normalizeSettings({});
  }
}

async function ensureAlarm() {
  if (!chrome.alarms) return;
  const seconds = Number(settings.backgroundInterval) || 0;
  try {
    const existing = await chrome.alarms.get(ALARM_NAME);
    if (!seconds) {
      if (existing) await chrome.alarms.clear(ALARM_NAME);
      return;
    }
    const period = Math.max(0.5, seconds / 60);
    if (existing && Math.abs(existing.periodInMinutes - period) < 1e-6) return;
    await chrome.alarms.create(ALARM_NAME, { delayInMinutes: period, periodInMinutes: period });
  } catch (error) {
    console.warn("[proxy-indicator] 设置定时器失败", error);
  }
}

/** 取 /proxies 里的策略组名。结果缓存在 state.groups 里，避免 Worker 每轮重启都重新请求。 */
async function loadGroupNames() {
  const cached = state.groups;
  if (cached && Date.now() - cached.at < GROUPS_TTL_MS) {
    groupNames = new Set(cached.names);
    return;
  }
  try {
    const names = groupNamesFromProxies(await mihomoGet(settings, "/proxies"));
    groupNames = new Set(names);
    state.groups = { at: Date.now(), names };
    markDirty();
  } catch (error) {
    // 取不到就沿用旧的；新旧都没有时 getLeaf 会退回 chains[0]。
    groupNames = new Set(cached ? cached.names : []);
  }
}

function ensureReady() {
  if (!readyPromise) {
    readyPromise = init().catch(error => console.error("[proxy-indicator] 初始化失败", error));
  }
  return readyPromise;
}

async function init() {
  await Promise.all([loadState(), loadSettings()]);
  drainPendingHosts();
  await Promise.all([ensureAlarm(), loadGroupNames()]);
}

/** 统一吞掉后台任务的异常，避免未处理的 Promise 拒绝；非 Controller 类错误打印出来便于排查。 */
function run(promise) {
  promise.catch(error => {
    if (!(error instanceof MihomoError)) console.error("[proxy-indicator]", error);
  });
}

// ================================================================ 请求追踪

function rememberHost(tabId, host) {
  if (!state) {
    pendingHosts.push([tabId, host]);
    return;
  }
  let hosts = state.tabHosts[tabId];
  if (!hosts || typeof hosts !== "object") {
    hosts = {};
    state.tabHosts[tabId] = hosts;
  }
  if (host in hosts) return;
  const keys = Object.keys(hosts);
  if (keys.length >= TAB_HOSTS_MAX) {
    let oldest = keys[0];
    for (const key of keys) if (hosts[key] < hosts[oldest]) oldest = key;
    delete hosts[oldest];
  }
  hosts[host] = Date.now();
  markDirty();
}

function drainPendingHosts() {
  while (pendingHosts.length) {
    const [tabId, host] = pendingHosts.shift();
    rememberHost(tabId, host);
  }
}

/** 扩展自己的页面（弹窗里加载的站点图标等）发出的请求不算到任何标签页上。 */
const SELF_ORIGIN = chrome.runtime.getURL("").replace(/\/$/, "");

/**
 * Edge 走系统代理时不会在本地解析目标主机，webRequest 里的 details.ip 基本为空，
 * 所以只按请求 URL 的主机名归属。在请求发出时记录，连接刚出现在 Mihomo 里就能归属。
 */
function onRequestStarted(details) {
  if (!details || details.tabId === undefined || details.tabId < 0) return;
  if (typeof details.initiator === "string" && details.initiator.startsWith(SELF_ORIGIN)) return;
  const host = hostOf(details.url);
  if (host) rememberHost(details.tabId, host);
}

function forgetTabHosts(tabId) {
  if (!state || !state.tabHosts[tabId]) return;
  delete state.tabHosts[tabId];
  markDirty();
}

// ================================================================ 一轮解析

function getSnapshot(force = false) {
  const now = Date.now();
  if (!force && (snapshot.pending || (snapshot.data && now - snapshot.at < SNAPSHOT_TTL_MS))) {
    return snapshot.promise;
  }
  const entry = { at: now, data: null, pending: true, promise: null };
  entry.promise = mihomoGet(settings, "/connections")
    .then(data => {
      entry.data = data;
      entry.at = Date.now();
      return data;
    })
    .finally(() => {
      entry.pending = false;
    });
  snapshot = entry;
  return entry.promise;
}

function safeTabs() {
  return chrome.tabs.query({}).catch(() => []);
}

function byDownloadDesc(a, b) {
  return b.download - a.download || b.start - a.start || (a.id < b.id ? -1 : 1);
}

/** 并发的触发合并成同一轮；force 时强制发起新的一轮。 */
function refreshAll(force = false) {
  if (cycleInFlight && !force) return cycleInFlight;
  const current = cycle(force).finally(() => {
    if (cycleInFlight === current) cycleInFlight = null;
  });
  cycleInFlight = current;
  return current;
}

async function cycle(force) {
  await ensureReady();
  const seqAtStart = new Map(navSeq);
  const tabs = await safeTabs();

  try {
    const raw = await getSnapshot(force);
    const { conns, byHost } = normalizeConnections(raw, { groupNames, mappings: settings.regionMappings });
    const { byTab } = attributeConnections(conns, byHost, state.tabHosts, tabs);
    const tabInfos = tabs.map(tab => summarizeTab(tab, byTab.get(tab.id) || [], state.lastResults));

    let remembered = false;
    for (const info of tabInfos) {
      if (info.state === "connected" && touchLastResult(state.lastResults, info, Date.now())) remembered = true;
    }
    if (remembered) markDirty();

    await applyToolbar(tabInfos.map(info => ({ tabId: info.tabId, seqAtStart, view: toolbarView(info) })));
    return { conns, tabInfos, byTab, at: Date.now() };
  } catch (error) {
    // Controller 不可用：所有标签页标成错误图标，让用户看得到原因。
    const message = describeMihomoError(error);
    apiDownUntil = Date.now() + API_DOWN_MS;
    await applyToolbar(tabs.map(tab => ({
      tabId: tab.id,
      seqAtStart,
      view: { icon: "error", badge: { text: "", color: BADGE_COLORS.region }, title: `${IDLE_TITLE} | ${message}` }
    })));
    throw error;
  } finally {
    if (stateDirty) flushState();
  }
}

// ================================================================ 工具栏

function iconPath(name) {
  return { 16: `icons/${name}-16.png`, 32: `icons/${name}-32.png`, 48: `icons/${name}-48.png` };
}

const NO_BADGE = { text: "", color: BADGE_COLORS.region };

function toolbarView(info) {
  if (info.state === "connected") {
    const node = info.node;
    const badge = settings.badgeText ? badgeOf(node) : NO_BADGE;
    const first = `${node.code || "PROXY"}${info.leaf ? ` · ${info.leaf}` : ""}`;
    const chain = formatChain(info.chains);
    const note = node.inferred ? "\n（地区按策略组名推断）" : "";
    return { icon: node.icon, badge, title: `${first}${chain ? `\n${chain}` : ""}${note}` };
  }
  if (info.state === "idle") {
    const previous = info.previous;
    const last = previous
      ? `\n最近一次观测（${formatRelative(previous.observedAt)}）：${(previous.node && previous.node.code) || "PROXY"} · ${previous.leaf}`
      : "";
    return { icon: "idle", badge: NO_BADGE, title: `${info.host} · 暂无活动连接${last}` };
  }
  return { icon: "idle", badge: NO_BADGE, title: IDLE_TITLE };
}

async function applyToolbar(items) {
  const live = new Set();
  const tasks = [];
  for (const item of items) {
    live.add(item.tabId);
    // 解析期间这个标签页又导航了：结果可能对应旧页面，留给下一次处理。
    if ((navSeq.get(item.tabId) || 0) !== (item.seqAtStart.get(item.tabId) || 0)) continue;
    const previous = state.applied[item.tabId];
    const view = item.view;
    if (previous && previous.i === view.icon && previous.b === view.badge.text && previous.t === view.title) continue;
    tasks.push(applyView(item.tabId, view, previous));
  }
  let pruned = false;
  for (const key of Object.keys(state.applied)) {
    if (!live.has(Number(key))) {
      delete state.applied[key];
      pruned = true;
    }
  }
  if (pruned) markDirty();
  await Promise.all(tasks);
}

async function applyView(tabId, view, previous) {
  try {
    if (!previous || previous.i !== view.icon) {
      await chrome.action.setIcon({ tabId, path: iconPath(view.icon) });
    }
    if (!previous || previous.b !== view.badge.text) {
      await chrome.action.setBadgeText({ tabId, text: view.badge.text });
      if (view.badge.text) {
        await chrome.action.setBadgeBackgroundColor({ tabId, color: view.badge.color });
        // 文字颜色只是外观，失败不影响其余更新。
        if (chrome.action.setBadgeTextColor) {
          try {
            await chrome.action.setBadgeTextColor({ tabId, color: "#ffffff" });
          } catch (error) {
            console.debug("[proxy-indicator] 角标文字颜色设置失败", error && error.message);
          }
        }
      }
    }
    if (!previous || previous.t !== view.title) {
      await chrome.action.setTitle({ tabId, title: view.title });
    }
    state.applied[tabId] = { i: view.icon, b: view.badge.text, t: view.title };
    markDirty();
  } catch (error) {
    // 标签页在查询之后被关闭了，或者是不支持设置的页面（例如 edge://）。下一次刷新会重新处理。
    delete state.applied[tabId];
    console.debug("[proxy-indicator] 更新工具栏失败", tabId, error && error.message);
  }
}

async function resetToolbar(tabId) {
  await ensureReady();
  const previous = state.applied[tabId];
  if (previous && previous.i === "idle" && !previous.b) return;
  await applyView(tabId, { icon: "idle", badge: NO_BADGE, title: IDLE_TITLE }, previous);
}

// ================================================================ DNS

/** 查某个域名的真实 IP（A + AAAA）。Controller 里代理连接的目标 IP 是由节点远程解析的，本机只能这样拿到。 */
async function resolveDns(input) {
  await ensureReady();
  const host = String(input ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!host || isIp(host)) return { ok: false, message: "IP 地址无需解析" };

  const cached = dnsCache.get(host);
  if (cached && cached.expires > Date.now()) {
    return cached.error ? { ok: false, host, message: cached.error } : { ok: true, host, ...cached.result };
  }
  if (Date.now() < apiDownUntil) return { ok: false, message: "Controller 不可用" };

  let pending = dnsPending.get(host);
  if (!pending) {
    pending = queryDns(host)
      .then(entry => {
        dnsCache.set(host, entry);
        return entry;
      })
      .catch(error => {
        dnsCache.set(host, { expires: Date.now() + DNS_ERROR_TTL_MS, error: describeMihomoError(error) });
        throw error;
      })
      .finally(() => {
        dnsPending.delete(host);
      });
    dnsPending.set(host, pending);
  }

  try {
    const entry = await pending;
    return { ok: true, host, ...entry.result };
  } catch (error) {
    return { ok: false, message: describeMihomoError(error) };
  }
}

async function queryDns(host) {
  const settled = await Promise.allSettled([
    mihomoGet(settings, dnsQueryPath(host, "A")),
    mihomoGet(settings, dnsQueryPath(host, "AAAA"))
  ]);
  if (settled.every(item => item.status === "rejected")) throw settled[0].reason;

  const ips = [];
  let minTtl = Infinity;
  let outcome = "empty";
  for (const item of settled) {
    if (item.status !== "fulfilled") continue;
    const parsed = parseDnsAnswer(item.value);
    if (parsed.state === "ok") {
      outcome = "ok";
      for (const answer of parsed.ips) {
        ips.push(answer);
        minTtl = Math.min(minTtl, answer.ttl || 60);
      }
    } else if (parsed.state === "nxdomain" && outcome !== "ok") {
      outcome = "nxdomain";
    }
  }
  const ttlSeconds = outcome === "ok" ? Math.min(300, Math.max(60, minTtl)) : 60;
  return { expires: Date.now() + ttlSeconds * 1000, result: { state: outcome, ips: ips.slice(0, 12), at: Date.now() } };
}

// ================================================================ 节点延迟

/**
 * 每个节点最近一次健康检查的延迟（来自 /providers/proxies，约 350 KB，缓存一分钟）。
 * 延迟只是附加信息：取不到时返回空表或旧缓存，绝不让它影响连接数据。
 */
async function loadDelays() {
  if (delayCache && Date.now() - delayCache.at < DELAYS_TTL_MS) return delayCache.map;
  try {
    const map = delaysFromProviders(await mihomoGet(settings, "/providers/proxies", 5000));
    delayCache = { at: Date.now(), map };
  } catch (error) {
    // 沿用旧缓存；从来没有过就给一张空表。稍后再试，不在这里重试。
    delayCache = { at: Date.now() - DELAYS_TTL_MS + DELAYS_RETRY_MS, map: delayCache ? delayCache.map : new Map() };
  }
  return delayCache.map;
}

function delayView(entry) {
  return entry ? { ms: entry.ms, at: entry.at, url: entry.url } : null;
}

/** 给标签页摘要附上延迟：有活动连接看当前节点，否则看最近一次观测到的节点。 */
function withDelay(info, delays) {
  const entry = delays && (delays.get(info.leaf) || (info.previous && delays.get(info.previous.leaf)));
  return { ...info, delay: delayView(entry) };
}

/**
 * 主动测一个节点的延迟（会让该节点发一个测试请求，约 1 秒）。
 * 订阅里的节点不在 /proxies 里，要走 provider 下的单节点健康检查接口；其余节点走 /proxies/{名字}/delay。
 * 同一节点进行中的测试合并。成功返回 { ok: true, ms, at }，失败返回 { ok: false, message }。
 */
async function testDelay(input) {
  await ensureReady();
  const name = String(input ?? "").trim();
  if (!name) return { ok: false, message: "没有可测试的节点" };

  let task = delayTests.get(name);
  if (!task) {
    task = runDelayTest(name).finally(() => delayTests.delete(name));
    delayTests.set(name, task);
  }
  return task;
}

async function runDelayTest(name) {
  const entry = (await loadDelays()).get(name) || null;
  const url = (entry && entry.url) || DELAY_TEST_URL;
  const query = `url=${encodeURIComponent(url)}&timeout=${DELAY_TEST_TIMEOUT_MS}`;
  const path = entry && entry.provider
    ? `/providers/proxies/${encodeURIComponent(entry.provider)}/${encodeURIComponent(name)}/healthcheck?${query}`
    : `/proxies/${encodeURIComponent(name)}/delay?${query}`;

  let data;
  try {
    data = await mihomoGet(settings, path, DELAY_TEST_TIMEOUT_MS + 2000);
  } catch (error) {
    // 503 / 504 是节点测试失败或超时，不是 Controller 本身出了问题。
    const message = error && error.code === "http" && (error.status === 503 || error.status === 504)
      ? "节点测试失败或超时"
      : describeMihomoError(error);
    return { ok: false, message };
  }

  const ms = Number(data && data.delay);
  if (!Number.isFinite(ms) || ms <= 0) return { ok: false, message: "节点测试失败或超时" };
  const at = Date.now();
  if (entry) delayCache.map.set(name, { ...entry, ms, at });
  return { ok: true, ms, at };
}

// ================================================================ 消息

function tabMeta(info) {
  return { tabId: info.tabId, title: info.title, favIconUrl: info.favIconUrl, host: info.host };
}

function senderTabId(sender) {
  return sender && sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : null;
}

/** 悬浮球只需要自己所在标签页的情况，不下发连接列表和其他标签页的信息。 */
function floatTab(info) {
  if (!info) return null;
  const previous = info.previous
    ? { leaf: info.previous.leaf, node: info.previous.node, chains: info.previous.chains, observedAt: info.previous.observedAt }
    : null;
  return {
    tabId: info.tabId,
    host: info.host,
    state: info.state,
    leaf: info.leaf,
    node: info.node,
    chains: info.chains,
    rule: info.rule,
    rulePayload: info.rulePayload,
    activeCount: info.activeCount,
    download: info.download,
    upload: info.upload,
    observedAt: info.observedAt,
    delay: info.delay,
    previous
  };
}

function countOf(tabInfos, conns) {
  const browser = conns.reduce((sum, conn) => sum + (conn.browser ? 1 : 0), 0);
  return {
    tabs: tabInfos.filter(info => info.state !== "unsupported").length,
    connected: tabInfos.filter(info => info.state === "connected").length,
    browser,
    other: conns.length - browser
  };
}

/** 一轮解析的结果里，这个标签页是否是可识别的网页。 */
function hasTab(resolved, tabId) {
  const info = resolved.tabInfos.find(item => item.tabId === tabId);
  return !!info && info.state !== "unsupported";
}

async function handleGetData(message, sender) {
  const view = ["tabs", "all", "float"].includes(message.view) ? message.view : "current";
  // 悬浮球（内容脚本）不需要、也不允许指定标签页：一律按发消息的那个标签页返回。
  const tabId = view === "float"
    ? senderTabId(sender)
    : Number.isInteger(message.tabId) ? message.tabId : null;

  let resolved;
  try {
    resolved = await refreshAll(!!message.force);
    // 合并进在途的一轮解析时，那一轮的标签页列表可能取自导航提交之前（url 还是空的），
    // 会把刚打开的网页当成“不支持”。这时补一轮新的，免得界面先闪一下“无法检测”。
    if (tabId !== null && view !== "tabs" && view !== "all" && !hasTab(resolved, tabId)) {
      resolved = await refreshAll(true);
    }
  } catch (error) {
    const failure = {
      ok: false,
      view,
      at: Date.now(),
      api: { ok: false, message: describeMihomoError(error) }
    };
    const tabs = await safeTabs();
    if (view === "float") {
      return { ...failure, tab: floatTab(summarizeTab(tabs.find(tab => tab.id === tabId) || null, [], null)) };
    }
    return {
      ...failure,
      counts: { tabs: 0, connected: 0, browser: 0, other: 0 },
      tabs: tabs.map(tab => summarizeTab(tab, [], null))
    };
  }

  const { conns, tabInfos, byTab, at } = resolved;
  const api = { ok: true };
  const counts = countOf(tabInfos, conns);
  const delays = view === "current" && tabId === null ? new Map() : await loadDelays();

  if (view === "float") {
    const info = tabInfos.find(item => item.tabId === tabId) || null;
    return { ok: true, view, at, api, tab: floatTab(info ? withDelay(info, delays) : null) };
  }

  if (view === "tabs") {
    return { ok: true, view, at, api, counts, tabs: tabInfos.map(info => withDelay(info, delays)) };
  }

  if (view === "all") {
    const shown = message.includeOthers ? conns : conns.filter(conn => conn.browser);
    const withDelays = shown.map(conn => ({ ...conn, delay: delayView(delays.get(conn.leaf)) }));
    return { ok: true, view, at, api, counts, conns: withDelays.sort(byDownloadDesc), tabs: tabInfos.map(tabMeta) };
  }

  const info = tabId === null ? null : tabInfos.find(item => item.tabId === tabId) || null;
  const tab = info
    ? withDelay({
        ...info,
        // 本页用到的每个节点的延迟，给“多节点”小标签用。
        nodeDelays: Object.fromEntries((info.nodes || []).map(node => [node.leaf, delayView(delays.get(node.leaf))])),
        connections: (byTab.get(info.tabId) || []).slice().sort(byDownloadDesc)
      }, delays)
    : null;
  return { ok: true, view, at, api, counts, tab };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  if (message.type === "GET_DATA") {
    handleGetData(message, sender).then(sendResponse, error => {
      sendResponse({ ok: false, api: { ok: false, message: describeMihomoError(error) } });
    });
    return true;
  }

  if (message.type === "RESOLVE_DNS") {
    resolveDns(message.host).then(sendResponse, error => {
      sendResponse({ ok: false, message: describeMihomoError(error) });
    });
    return true;
  }

  if (message.type === "TEST_DELAY") {
    testDelay(message.name).then(sendResponse, error => {
      sendResponse({ ok: false, message: describeMihomoError(error) });
    });
    return true;
  }

  if (message.type === "OPEN_POPUP") {
    // 悬浮球被点击：打开工具栏弹窗。只在当前窗口处于激活状态时才会成功（用户点击页面时就是如此）。
    // 不带 windowId：按“当前激活的窗口”打开，是实测在 Edge 上可用的调用方式。
    openPopup().then(() => sendResponse({ ok: true }), error => {
      sendResponse({ ok: false, message: popupFailureText(error) });
    });
    return true;
  }

  return false;
});

function openPopup() {
  if (typeof chrome.action.openPopup !== "function") {
    return Promise.reject(new Error("unsupported"));
  }
  return chrome.action.openPopup();
}

function popupFailureText(error) {
  const text = String((error && error.message) || "");
  return /already/i.test(text)
    ? "弹窗已经打开"
    : `未能打开弹窗，请点击工具栏图标${text ? `（${text}）` : ""}`;
}

// ================================================================ 事件

// 所有监听器都在顶层同步注册：Worker 一启动就必须能收事件。

chrome.webRequest.onBeforeRequest.addListener(onRequestStarted, WEB_FILTER);
// WebSocket 握手对应的主机名也记录下来（清单里声明了 ws / wss 的主机权限），
// 这样聊天、推送这类长连接也能归属到发起它的标签页。个别版本不支持这个过滤规则时忽略即可。
try {
  chrome.webRequest.onBeforeRequest.addListener(onRequestStarted, { urls: ["ws://*/*", "wss://*/*"] });
} catch (error) {
  // ignore
}

chrome.tabs.onActivated.addListener(() => {
  run(refreshAll());
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    // 真正的文档切换：立即回到 idle，并丢掉这个标签页请求过的主机名。SPA 路由不会触发这里。
    navSeq.set(tabId, (navSeq.get(tabId) || 0) + 1);
    forgetTabHosts(tabId);
    run(resetToolbar(tabId));
  } else if (changeInfo.url) {
    // SPA 路由：页面还在，连接还在，只补查一次。
    setTimeout(() => run(refreshAll()), URL_RECHECK_DELAY);
  }

  if (changeInfo.status === "complete") {
    // 核心可能在页面加载完成后才登记第一条连接，所以补查两次。
    for (const delay of NAV_RECHECK_DELAYS) {
      setTimeout(() => run(refreshAll()), delay);
    }
  }
});

chrome.tabs.onRemoved.addListener(tabId => {
  navSeq.delete(tabId);
  if (!state) return;
  let changed = false;
  if (state.tabHosts[tabId]) {
    delete state.tabHosts[tabId];
    changed = true;
  }
  if (state.applied[tabId]) {
    delete state.applied[tabId];
    changed = true;
  }
  if (changed) markDirty();
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm && alarm.name === ALARM_NAME) run(refreshAll());
});

chrome.runtime.onStartup.addListener(() => {
  run(refreshAll());
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  // 拖动悬浮球只会改 floatY。后台不用这个值，不必为它重新请求 Controller。
  if (Object.keys(changes).every(key => key === "floatY")) return;
  run(loadSettings().then(() => Promise.all([ensureAlarm(), refreshAll(true)])));
});

ensureReady();
