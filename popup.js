"use strict";

/*
 * Proxy Indicator — 弹窗。
 * 无框架：固定字段“值变了才写”，列表做 keyed 复用，
 * 保证 1.5 秒轮询下不闪烁、不丢滚动位置和展开状态。
 * 动态内容一律用 DOM API / textContent，不拼接 innerHTML。
 */

const $ = id => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setText(node, text) {
  const value = text === null || text === undefined ? "" : String(text);
  if (node.textContent !== value) node.textContent = value;
}

function setHidden(node, hidden) {
  if (node.hidden !== !!hidden) node.hidden = !!hidden;
}

function setClass(node, name, on) {
  if (node.classList.contains(name) !== !!on) node.classList.toggle(name, !!on);
}

function iconUrl(name, size) {
  return `icons/${name || "proxy"}-${size}.png`;
}

function setImg(img, name, size) {
  const src = iconUrl(name, size);
  if (img.getAttribute("src") !== src) img.src = src;
}

function uniq(list) {
  return [...new Set(list.filter(Boolean))];
}

function ruleText(item) {
  if (!item || !item.rule) return "—";
  return item.rulePayload ? `${item.rule} · ${item.rulePayload}` : item.rule;
}

function matchAny(query, values) {
  return values.some(value => typeof value === "string" && value.toLowerCase().includes(query));
}

const INBOUND_LABEL = { proxy: "本地代理", tun: "TUN", inner: "内部" };
const STALE_MS = 60000; // Controller 出错后，多久以内的旧数据还继续显示

const state = {
  view: "current",
  activeTabId: null,
  selectedTabId: null,          // null = 跟随活动标签页
  searches: { tabs: "", all: "" },
  includeOthers: false,
  expanded: new Set(),
  res: null,                    // 最近一次成功的 GET_DATA 响应
  apiError: "",
  swError: "",
  updatedAt: 0,
  dns: null,
  dnsHost: "",
  dnsByHost: new Map(),         // 展开的连接行按域名查到的解析结果
  popupInterval: DEFAULTS.popupInterval,
  test: { busy: false, note: "", until: 0 },   // “测速”按钮的状态和结果提示
  inFlight: false,
  timer: null
};

function send(message) {
  return chrome.runtime.sendMessage(message);
}

function dataFor(view) {
  return state.res && state.res.view === view ? state.res : null;
}

// ================================================================ 轮询

/** 确定这一轮要查哪个标签页，并顺带知道它的主机名（用来查 DNS）。 */
async function buildRequest(force) {
  const tab = await chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => tabs[0] || null);
  state.activeTabId = tab ? tab.id : null;

  const tabId = state.selectedTabId === null ? state.activeTabId : state.selectedTabId;

  let dnsHost = "";
  if (state.view === "current") {
    const previous = state.res && state.res.view === "current" ? state.res.tab : null;
    if (previous && previous.tabId === tabId) dnsHost = previous.host;
    else if (tab && tab.id === tabId) dnsHost = hostOf(tab.url || "");
  }
  return { type: "GET_DATA", view: state.view, tabId, includeOthers: state.includeOthers, force: !!force, dnsHost };
}

async function poll(force = false) {
  if (state.inFlight) return;
  clearTimeout(state.timer);
  state.timer = null;
  state.inFlight = true;
  setClass($("refresh"), "spinning", true);

  let delay = state.popupInterval;
  try {
    const request = await buildRequest(force);
    const needDns = request.view === "current" && !!request.dnsHost;
    const [res, dns] = await Promise.all([
      send(request),
      needDns ? send({ type: "RESOLVE_DNS", host: request.dnsHost }) : Promise.resolve(null)
    ]);

    state.swError = "";
    if (res && res.ok) {
      state.res = res;
      state.updatedAt = Date.now();
      state.apiError = "";
      if (res.view === "current" && state.selectedTabId !== null && !res.tab) state.selectedTabId = null; // 选中的标签页已关闭
    } else {
      state.apiError = (res && res.api && res.api.message) || "未知错误";
      if (Date.now() - state.updatedAt > STALE_MS) state.res = null;
    }
    if (needDns) {
      state.dns = dns;
      state.dnsHost = request.dnsHost;
    }
  } catch (error) {
    // 后台 Service Worker 没有响应（例如扩展刚被重新加载）。
    state.swError = error && error.message ? error.message : String(error);
    if (Date.now() - state.updatedAt > STALE_MS) state.res = null;
    delay = 3000;
  } finally {
    state.inFlight = false;
    setClass($("refresh"), "spinning", false);
    try {
      render();
    } catch (error) {
      console.error("[proxy-indicator] 渲染失败", error);
    }
    const failed = !!(state.apiError || state.swError);
    const otherView = !state.res || state.res.view !== state.view;
    state.timer = setTimeout(poll, otherView ? 0 : failed ? Math.max(delay, 3000) : delay);
  }
}

// ================================================================ 通用渲染

/**
 * 让容器里的行与 items 一一对应：已有的行复用并更新，多余的移除，缺少的创建。
 * 行元素不会被重建，所以滚动位置和展开状态都能保留。
 */
function reconcileRows(container, items, keyOf, createRow, updateRow) {
  const rows = container._rows || (container._rows = new Map());
  const keep = new Set();
  let cursor = container.firstElementChild;

  for (const item of items) {
    const key = keyOf(item);
    keep.add(key);
    let row = rows.get(key);
    if (!row) {
      row = createRow(item);
      rows.set(key, row);
    }
    updateRow(row, item);
    if (row !== cursor) container.insertBefore(row, cursor);
    cursor = row.nextSibling;
  }

  for (const [key, row] of rows) {
    if (!keep.has(key)) {
      row.remove();
      rows.delete(key);
    }
  }
}

function setFavicon(container, url) {
  const usable = typeof url === "string" && /^(https?:|data:image\/)/i.test(url);
  let img = container.querySelector("img");
  if (!usable) {
    if (img) img.remove();
    return;
  }
  if (!img) {
    img = document.createElement("img");
    img.alt = "";
    img.addEventListener("error", () => img.remove());
    container.append(img);
  }
  if (img.getAttribute("src") !== url) img.src = url;
}

function nodeSub(node) {
  if (!node) return "";
  if (node.kind === "direct") return "直接连接 · 未经过代理节点";
  if (node.kind === "reject") return "连接被规则拦截";
  const parts = [];
  if (node.code) parts.push(node.name || node.code);
  if (node.inferred) parts.push("地区按策略组名推断");
  return parts.join(" · ") || "代理节点";
}

function dnsText(dns, limit) {
  if (!dns) return "解析中…";
  if (!dns.ok) return dns.message || "解析失败";
  if (dns.state === "nxdomain") return "域名不存在（NXDOMAIN）";
  if (!dns.ips || !dns.ips.length) return "没有解析到 A / AAAA 记录";
  const list = dns.ips.slice(0, limit || 4).map(item => item.ip);
  return list.join("  ") + (dns.ips.length > list.length ? `  …共 ${dns.ips.length} 条` : "");
}

function renderHeader() {
  const error = state.apiError || state.swError;
  const pill = $("api-pill");
  pill.className = `pill ${error ? "error" : state.res ? "ok" : "wait"}`;
  setText($("api-label"), error ? "Controller 连接失败" : state.res ? "Controller 已连接" : "检测中");

  setHidden($("banner"), !error);
  if (error) setText($("banner-text"), error);

  const counts = state.res ? state.res.counts : null;
  setHidden($("seg-tabs"), !counts);
  setHidden($("seg-all"), !counts);
  if (counts) {
    setText($("seg-tabs"), String(counts.tabs));
    setText($("seg-all"), String(state.includeOthers ? counts.browser + counts.other : counts.browser));
  }

  setText($("updated"), state.updatedAt ? `更新于 ${formatClock(state.updatedAt)}` : "尚未更新");
  setHidden($("stale-note"), !(error && state.res));
  setText($("interval-note"), `${Math.round(state.popupInterval / 100) / 10} 秒自动刷新`);
}

function render() {
  if (state.test.note && state.test.until && Date.now() > state.test.until) state.test.note = "";
  renderHeader();
  if (state.view === "current") renderCurrent();
  else if (state.view === "tabs") renderTabs();
  else renderAll();
}

// ================================================================ 当前标签页

function renderCurrent() {
  const res = dataFor("current");
  const info = res ? res.tab : null;

  if (info) {
    setFavicon($("c-favicon"), info.favIconUrl);
    setText($("c-title"), info.title || info.host || "无标题");
    setText($("c-host"), info.host || info.url);
  } else {
    setFavicon($("c-favicon"), "");
    setText($("c-title"), state.apiError || state.swError ? "无法获取数据" : "正在读取…");
    setText($("c-host"), "—");
  }
  setHidden($("c-foreign"), !(info && state.selectedTabId !== null && info.tabId !== state.activeTabId));

  renderNodeCard(info);
  renderStats(info);
  renderIpDns(info);
  renderNodeChips(info);
  renderConnList(info);
}

function renderNodeCard(info) {
  let view;
  const problem = state.apiError || state.swError;
  if (!info) {
    view = problem
      ? { tone: "error", label: "连接失败", icon: "error", leaf: "检测失败", sub: "无法获取 Mihomo 连接信息", chain: "—", rule: problem }
      : { tone: "wait", label: "检测中", icon: "idle", leaf: "正在检测", sub: "等待 Controller 响应", chain: "—", rule: "—" };
  } else if (info.state === "connected") {
    view = {
      tone: "ok", label: "已连接", icon: info.node.icon, leaf: info.leaf || "未知节点",
      sub: nodeSub(info.node), chain: formatChain(info.chains), rule: ruleText(info)
    };
  } else if (info.state === "idle" && info.previous) {
    const previous = info.previous;
    view = {
      tone: "idle", label: "暂无活动连接", icon: previous.node ? previous.node.icon : "proxy", leaf: previous.leaf,
      sub: `最近一次观测 · ${formatRelative(previous.observedAt)}`, chain: formatChain(previous.chains), rule: ruleText(previous), stale: true
    };
  } else if (info.state === "idle") {
    view = { tone: "idle", label: "暂无活动连接", icon: "idle", leaf: "暂无活动连接", sub: "页面可能还没有发起网络请求，或连接已经结束", chain: "—", rule: "—" };
  } else {
    view = { tone: "idle", label: "不支持", icon: "idle", leaf: "无法检测", sub: "当前页面不是普通网页", chain: "—", rule: "请打开 HTTP 或 HTTPS 网站" };
  }

  $("c-state").className = `pill ${view.tone}`;
  setText($("c-state-text"), view.label);
  setClass($("c-card"), "stale", !!view.stale);
  setImg($("c-flag"), view.icon, 48);
  setText($("c-leaf"), view.leaf);
  setText($("c-node-sub"), view.sub);
  setText($("c-chain"), view.chain || "—");
  setText($("c-rule"), view.rule);
  renderDelay(info);
}

/** 标签页摘要对应的节点：有活动连接时是当前节点，否则是最近一次观测到的节点。 */
function nodeOf(info) {
  if (!info) return null;
  if (info.state === "connected") return info.node || null;
  if (info.state === "idle" && info.previous) return info.previous.node || null;
  return null;
}

/** 节点卡里的延迟：数值（按快慢着色）、多久前测得，以及“测速”按钮。 */
function renderDelay(info) {
  const node = nodeOf(info);
  const testable = !!(node && node.kind === "proxy");
  const delay = testable ? info.delay || null : null;
  const chip = $("c-delay");

  setText(chip, delay ? delayText(delay) : testable ? "未测" : "—");
  chip.dataset.tone = delay ? delayTone(delay) : "none";
  setClass(chip, "stale", !!delay && isDelayStale(delay));
  // 说明只写“多久前测得”；测试地址放在悬停提示里，免得这一行折成好几行。
  const note = $("c-delay-note");
  const full = state.test.note || (delay ? delayNote(delay) : "");
  setText(note, state.test.note || (delay ? `${formatRelative(delay.at)}测得` : ""));
  note.title = full;

  const button = $("c-test");
  setHidden(button, !testable);
  button.disabled = state.test.busy;
  setClass(button, "spinning", state.test.busy);
}

/** 让当前节点重新测一次延迟（会发一个测试请求），然后立刻取一次新的结果。 */
async function testDelay() {
  const info = state.res && state.res.view === "current" ? state.res.tab : null;
  const leaf = info && info.state === "connected" ? info.leaf : info && info.previous ? info.previous.leaf : "";
  if (!leaf || state.test.busy) return;
  state.test = { busy: true, note: "正在测试…", until: 0 };
  render();
  let note;
  try {
    const res = await send({ type: "TEST_DELAY", name: leaf });
    note = res && res.ok ? `刚刚测得 ${res.ms} ms` : (res && res.message) || "测速失败";
  } catch (error) {
    note = "后台没有响应，请刷新后重试";
  }
  state.test = { busy: false, note, until: Date.now() + 6000 };
  poll(true);
}

function renderStats(info) {
  const connected = info && info.state === "connected";
  setText($("c-s-conns"), connected ? String(info.activeCount) : "—");
  setText($("c-s-nodes"), connected ? String(info.nodeCount) : "—");
  setText($("c-s-down"), connected ? formatBytes(info.download) : "—");
  setText($("c-s-up"), connected ? formatBytes(info.upload) : "—");
}

/** 给一个 <dd> 填一组小标签；内容没变就不碰 DOM。items 为空时显示 mutedText。 */
function setChips(node, items, mutedText) {
  const key = items.length ? `c:${items.join("|")}` : `m:${mutedText || "—"}`;
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  node.replaceChildren();
  if (!items.length) {
    node.append(el("span", "muted", mutedText || "—"));
    return;
  }
  const list = el("div", "ip-list");
  for (const item of items) {
    list.append(el("span", /[0-9a-f]:.*:/.test(item) ? "ip v6" : "ip", item));
  }
  node.append(list);
}

function renderIpDns(info) {
  const conns = info && info.state === "connected" ? info.connections : [];
  const targets = uniq(conns.filter(conn => conn.ip).map(conn => (conn.port ? `${conn.ip}:${conn.port}` : conn.ip))).slice(0, 4);
  const remote = conns.filter(conn => conn.remoteResolved).length;
  // 代理连接的目标 IP 由节点远程解析，本机拿不到，这里明确说出来而不是留空。
  setChips($("c-target"), targets, remote ? `由节点远程解析（${remote} 条代理连接）` : "—");

  setChips($("c-entry"), uniq(conns.map(conn => conn.nodeEntryIp)).slice(0, 4), "—");
  setChips($("c-mode"), uniq(conns.map(conn => conn.dnsMode)), "—");
  setChips($("c-inbound"), uniq(conns.map(conn => INBOUND_LABEL[conn.inbound] || conn.inbound)), "—");
  const inboundNames = uniq(conns.map(conn => conn.inboundName)).join(" · ");
  $("c-inbound").title = inboundNames;

  const box = $("c-dns");
  const host = info && info.state !== "unsupported" ? info.host : "";
  const dns = state.dns && state.dns.host === host ? state.dns : null;
  if (!host) setChips(box, [], "—");
  else if (!dns) setChips(box, [], "解析中…");
  else if (!dns.ok || dns.state !== "ok") setChips(box, [], dnsText(dns));
  else setChips(box, dns.ips.map(item => item.ip), "没有解析到 A / AAAA 记录");

  const ttl = dns && dns.ok && dns.state === "ok" && dns.ips.length ? Math.min(...dns.ips.map(item => item.ttl)) : 0;
  setText($("c-dns-note"), ttl ? `TTL ${ttl}s · ${formatRelative(dns.at)}解析` : dns && (!dns.ok || dns.state !== "ok") ? "解析失败" : "");
}

function renderNodeChips(info) {
  const box = $("c-nodes");
  if (!info || info.nodeCount <= 1) {
    setHidden(box, true);
    box.dataset.key = "";
    return;
  }
  setHidden(box, false);
  const delays = info.nodeDelays || {};
  const key = info.nodes.map(node => `${node.leaf}:${node.count}:${delayText(delays[node.leaf])}`).join("|");
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.replaceChildren();
  for (const node of info.nodes) {
    const chip = el("span", "chip");
    const img = document.createElement("img");
    img.src = iconUrl(node.node && node.node.icon, 32);
    img.alt = "";
    img.width = 16;
    img.height = 16;
    const latency = delayText(delays[node.leaf]);
    chip.append(img, el("span", "", node.leaf), el("span", "count", `×${node.count}${latency === "—" ? "" : ` · ${latency}`}`));
    box.append(chip);
  }
  box.append(el("span", "muted", "本页用了多个节点"));
}

function renderConnList(info) {
  const list = $("c-conns");
  const conns = info && info.state === "connected" ? info.connections : [];
  reconcileRows(list, conns, conn => conn.id, createConnRow, (row, conn) => updateConnRow(row, conn, { mode: "current" }));
  setHidden(list, conns.length === 0);

  let hint = "";
  let message = "";
  if (info && info.state === "connected") hint = `${conns.length} 条 · 点击展开详情`;
  else if (info && info.state === "idle") {
    message = info.previous ? "连接已经结束。刷新页面后会重新出现。" : "网页发起请求后，会在这里列出它的每一条连接。";
  } else if (!info && (state.apiError || state.swError)) message = "Controller 不可用，无法列出连接。";
  setText($("c-list-hint"), hint);
  setText($("c-empty"), message);
  setHidden($("c-empty"), !message);
}

// ================================================================ 连接行（两个视图共用）

function createConnRow() {
  const row = el("div", "conn-row");
  const main = el("button", "conn-main");
  main.type = "button";

  const left = el("div", "conn-left");
  const hostLine = el("div", "conn-host-line");
  const host = el("span", "conn-host");
  const tags = el("span", "conn-tags");
  const sub = el("div", "conn-sub");
  hostLine.append(host, tags);
  left.append(hostLine, sub);

  const source = el("div", "conn-source");
  const node = el("div", "conn-node");
  const flag = document.createElement("img");
  flag.className = "flag";
  flag.alt = "";
  flag.width = 16;
  flag.height = 16;
  const nodeText = el("div", "conn-node-text");
  const leaf = el("div", "conn-leaf");
  const rule = el("div", "conn-rule");
  nodeText.append(leaf, rule);
  node.append(flag, nodeText);

  const traffic = el("div", "conn-traffic");
  const down = el("div", "conn-down");
  const up = el("div", "conn-up");
  traffic.append(down, up);

  const detail = el("div", "conn-detail");
  const kv = el("dl", "kv");
  detail.append(kv);

  main.append(left, source, node, traffic);
  row.append(main, detail);
  row._refs = { host, tags, sub, source, flag, leaf, rule, down, up, detail, kv };
  main.addEventListener("click", () => toggleRow(row));
  return row;
}

function connSub(conn, now) {
  const parts = [];
  if (conn.ip) parts.push(conn.port ? `${conn.ip}:${conn.port}` : conn.ip);
  else if (conn.remoteResolved) parts.push("IP 由节点远程解析");
  if (conn.start) parts.push(`持续 ${formatElapsed(now - conn.start)}`);
  return parts.join(" · ");
}

function updateConnRow(row, conn, ctx) {
  const refs = row._refs;
  const now = Date.now();
  row._conn = conn;
  row._ctx = ctx;
  row.dataset.id = conn.id;
  row.dataset.host = conn.host;
  setClass(row, "mode-all", ctx.mode === "all");

  setText(refs.host, conn.host || "未知主机");
  setText(refs.sub, connSub(conn, now));

  // “共用”标记（当前标签页视图）与来源标签页（全部连接视图）只在变化时重建。
  const tagKey = ctx.mode === "current" && conn.tabIds.length > 1 ? String(conn.tabIds.length) : "";
  if (row.dataset.tagKey !== tagKey) {
    row.dataset.tagKey = tagKey;
    refs.tags.replaceChildren();
    if (tagKey) refs.tags.append(el("span", "tag", `共用 ×${tagKey}`));
  }
  const sourceKey = ctx.mode === "all" ? conn.tabIds.join(",") : "";
  if (row.dataset.sourceKey !== sourceKey) {
    row.dataset.sourceKey = sourceKey;
    let text = "";
    if (ctx.mode === "all") {
      text = "其他应用";
      if (conn.tabIds.length) {
        const first = ctx.tabById.get(conn.tabIds[0]);
        text = (first && (first.title || first.host)) || "未知标签页";
        if (conn.tabIds.length > 1) text += ` 等 ${conn.tabIds.length} 个`;
      }
    }
    setText(refs.source, text);
    refs.source.title = text;
  }

  setText(refs.leaf, conn.leaf || "未知节点");
  setText(refs.rule, ruleText(conn));
  setImg(refs.flag, conn.node ? conn.node.icon : "proxy", 32);
  setText(refs.down, `↓ ${formatBytes(conn.download)}`);
  setText(refs.up, `↑ ${formatBytes(conn.upload)}`);

  const open = state.expanded.has(conn.id);
  setClass(row, "expanded", open);
  setHidden(refs.detail, !open);
  if (open) renderConnDetail(refs.kv, conn, ctx);
}

function renderConnDetail(kv, conn, ctx) {
  const rows = [
    ["链路", formatChain(conn.chains) || "—"],
    ["规则", ruleText(conn)],
    ["目标 IP", conn.ip ? (conn.port ? `${conn.ip}:${conn.port}` : conn.ip) : conn.remoteResolved ? "由节点远程解析（本机拿不到）" : "—"],
    ["节点入口 IP", conn.nodeEntryIp || "—"]
  ];
  if (conn.host && !conn.hostIsIp) rows.push(["Mihomo DNS", dnsText(state.dnsByHost.get(conn.host), 3)]);
  if (conn.delay) rows.push(["节点延迟", `${delayText(conn.delay)} · ${delayNote(conn.delay)}`]);
  rows.push(["DNS 模式", conn.dnsMode || "—"]);
  rows.push(["入口", `${INBOUND_LABEL[conn.inbound] || conn.inbound}${conn.inboundName ? ` · ${conn.inboundName}` : ""}`]);
  if (conn.sniffHost) rows.push(["嗅探域名", conn.sniffHost]);
  if (conn.start) rows.push(["开始于", `${formatClock(conn.start)} · 已持续 ${formatElapsed(Date.now() - conn.start)}`]);
  if (ctx.mode === "all" && conn.tabIds.length) {
    rows.push(["来源标签页", conn.tabIds.map(id => {
      const tab = ctx.tabById.get(id);
      return tab ? tab.title || tab.host : String(id);
    }).join("；")]);
  }
  rows.push(["流量", `下载 ${formatBytes(conn.download)} · 上传 ${formatBytes(conn.upload)}`]);

  const key = JSON.stringify(rows);
  if (kv.dataset.key === key) return;
  kv.dataset.key = key;
  kv.replaceChildren();
  for (const [label, value] of rows) kv.append(el("dt", "", label), el("dd", "", value));
}

function toggleRow(row) {
  const conn = row._conn;
  if (!conn) return;
  const id = conn.id;
  const open = !state.expanded.has(id);
  if (open) state.expanded.add(id);
  else state.expanded.delete(id);
  // 展开状态只保留最近的两百条，避免长时间打开弹窗后无限增长。
  if (state.expanded.size > 200) state.expanded.delete(state.expanded.values().next().value);
  updateConnRow(row, conn, row._ctx);

  // 展开时按这条连接的域名查一次真实 IP（后台有缓存，同一个域名只查一次）。
  if (open && conn.host && !conn.hostIsIp && !state.dnsByHost.has(conn.host)) {
    state.dnsByHost.set(conn.host, null);
    send({ type: "RESOLVE_DNS", host: conn.host })
      .then(
        result => { state.dnsByHost.set(conn.host, result); },
        error => { state.dnsByHost.set(conn.host, { ok: false, message: error && error.message }); }
      )
      .then(() => {
        if (state.expanded.has(id) && row._conn) updateConnRow(row, row._conn, row._ctx);
      });
  }
}

// ================================================================ 全部标签页

function createTabItem(item) {
  if (item.kind === "window") return el("div", "group-head");
  const row = el("button", "tab-row");
  row.type = "button";

  const main = el("div", "tab-main");
  const favicon = el("span", "favicon");
  const text = el("div", "tab-text");
  const title = el("div", "tab-title");
  const host = el("div", "tab-host");
  text.append(title, host);
  main.append(favicon, text);

  const node = el("div", "conn-node");
  const flag = document.createElement("img");
  flag.className = "flag";
  flag.alt = "";
  flag.width = 16;
  flag.height = 16;
  const leaf = el("div", "conn-leaf");
  const latency = el("span", "latency");
  latency.hidden = true;
  node.append(flag, leaf, latency);

  const count = el("span", "count-pill");
  row.append(main, node, count);
  row._refs = { favicon, title, host, flag, leaf, latency, count };
  row.addEventListener("click", () => selectTab(item.info.tabId));
  return row;
}

function updateTabItem(row, item) {
  if (item.kind === "window") {
    setText(row, item.label);
    return;
  }
  const info = item.info;
  const refs = row._refs;
  setFavicon(refs.favicon, info.favIconUrl);
  setText(refs.title, info.title || info.host || "无标题");
  setText(refs.host, info.host);
  row.title = `${info.title || ""}\n${info.host}`;

  if (info.state === "connected") {
    setImg(refs.flag, info.node.icon, 32);
    setText(refs.leaf, info.leaf || "未知节点");
    setText(refs.count, String(info.activeCount));
    setClass(refs.count, "on", true);
  } else if (info.state === "idle" && info.previous) {
    const previous = info.previous;
    setImg(refs.flag, previous.node ? previous.node.icon : "proxy", 32);
    refs.flag.style.opacity = ".55";
    setText(refs.leaf, `${previous.leaf}（最近）`);
    setText(refs.count, "");
    setClass(refs.count, "on", false);
  } else {
    setImg(refs.flag, "idle", 32);
    refs.flag.style.opacity = "";
    setText(refs.leaf, info.state === "idle" ? "暂无活动连接" : "不支持");
    setText(refs.count, "");
    setClass(refs.count, "on", false);
  }
  if (info.state !== "idle" || !info.previous) refs.flag.style.opacity = "";
  // 延迟只在节点是代理节点时显示：数值加“多久前测得”，悬停可见。
  const node = nodeOf(info);
  const delay = node && node.kind === "proxy" ? info.delay || null : null;
  refs.latency.hidden = !delay;
  if (delay) {
    setText(refs.latency, delayText(delay));
    refs.latency.dataset.tone = delayTone(delay);
    setClass(refs.latency, "stale", isDelayStale(delay));
    refs.latency.title = `节点延迟 · ${delayNote(delay)}`;
  }
  setClass(row, "current", info.tabId === state.activeTabId);
}

function renderTabs() {
  const res = dataFor("tabs");
  const list = $("t-list");
  const empty = $("t-empty");
  if (!res) {
    reconcileRows(list, [], () => "", createTabItem, updateTabItem);
    setText($("t-summary"), "—");
    setText(empty, state.apiError || state.swError ? "Controller 不可用，无法列出标签页。" : "正在读取…");
    setHidden(empty, false);
    return;
  }

  const infos = res.tabs.filter(info => info.state !== "unsupported");
  const query = state.searches.tabs.trim().toLowerCase();
  const matched = query
    ? infos.filter(info => matchAny(query, [info.title, info.host, info.leaf, info.node && info.node.code, info.node && info.node.name]))
    : infos;

  const byWindow = new Map();
  for (const info of matched) {
    const group = byWindow.get(info.windowId) || [];
    group.push(info);
    byWindow.set(info.windowId, group);
  }
  const windowIds = [...byWindow.keys()].sort((a, b) => a - b);
  const items = [];
  windowIds.forEach((windowId, index) => {
    const group = byWindow.get(windowId).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    items.push({ kind: "window", label: `${windowIds.length > 1 ? `窗口 ${index + 1}` : "标签页"} · ${group.length} 个` });
    for (const info of group) items.push({ kind: "tab", info });
  });

  reconcileRows(list, items, item => (item.kind === "window" ? `w${item.label}` : `t${item.info.tabId}`), createTabItem, updateTabItem);
  setHidden(empty, items.length > 0);
  setText(empty, query ? "没有匹配的标签页" : "没有可检测的标签页");

  const connected = infos.filter(info => info.state === "connected");
  const leaves = new Set(connected.map(info => info.leaf));
  const summary = `${infos.length} 个标签页 · ${connected.length} 个有活动连接 · 共 ${leaves.size} 个节点`;
  setText($("t-summary"), query ? `匹配 ${matched.length} 个（${summary}）` : summary);
}

// ================================================================ 全部连接

function renderAll() {
  const res = dataFor("all");
  const list = $("a-conns");
  const empty = $("a-empty");
  setText($("a-others-count"), state.res && state.res.counts && state.res.counts.other ? `（${state.res.counts.other}）` : "");

  if (!res) {
    reconcileRows(list, [], () => "", createConnRow, () => {});
    setText($("a-summary"), "—");
    setText(empty, state.apiError || state.swError ? "Controller 不可用，无法列出连接。" : "正在读取…");
    setHidden(empty, false);
    return;
  }

  const tabById = new Map((res.tabs || []).map(tab => [tab.tabId, tab]));
  const query = state.searches.all.trim().toLowerCase();
  const conns = query
    ? res.conns.filter(conn => matchAny(query, [
        conn.host, conn.ip, conn.nodeEntryIp, conn.leaf, conn.rule, conn.rulePayload,
        ...conn.tabIds.map(id => { const tab = tabById.get(id); return tab ? `${tab.title} ${tab.host}` : ""; })
      ]))
    : res.conns;

  const ctx = { mode: "all", tabById };
  reconcileRows(list, conns, conn => conn.id, createConnRow, (row, conn) => updateConnRow(row, conn, ctx));
  setHidden(empty, conns.length > 0);
  setText(empty, query ? "没有匹配的连接" : "当前没有归属到浏览器的连接");

  let download = 0;
  let upload = 0;
  for (const conn of conns) {
    download += conn.download;
    upload += conn.upload;
  }
  const scope = state.includeOthers ? "全部连接" : "浏览器连接";
  const others = state.includeOthers && res.counts.other ? ` · 其中其他应用 ${res.counts.other}` : "";
  setText($("a-summary"), `${query ? "匹配" : scope} ${conns.length} 条 · 下载 ${formatBytes(download)} · 上传 ${formatBytes(upload)}${others}`);
}

// ================================================================ 交互

function syncViews() {
  for (const button of document.querySelectorAll(".seg")) {
    button.setAttribute("aria-selected", String(button.dataset.view === state.view));
  }
  for (const name of ["current", "tabs", "all"]) setHidden($(`view-${name}`), name !== state.view);
}

function switchView(view) {
  if (state.view === view) return;
  state.view = view;
  syncViews();
  $("scroller").scrollTop = 0;
  poll(true);
}

function selectTab(tabId) {
  state.selectedTabId = tabId;
  if (state.view === "current") poll(true);
  else switchView("current");
}

function openOptions() {
  chrome.runtime.openOptionsPage();
}

async function jumpToSelected() {
  const res = dataFor("current");
  const info = res && res.tab;
  if (!info) return;
  try {
    await chrome.tabs.update(info.tabId, { active: true });
    if (info.windowId !== undefined && info.windowId !== null) await chrome.windows.update(info.windowId, { focused: true });
  } catch (error) {
    console.warn("[proxy-indicator] 跳转标签页失败", error);
  }
}

function bind() {
  for (const button of document.querySelectorAll(".seg")) {
    button.addEventListener("click", () => switchView(button.dataset.view));
  }
  $("refresh").addEventListener("click", () => poll(true));
  $("settings").addEventListener("click", openOptions);
  $("banner-settings").addEventListener("click", openOptions);
  $("c-jump").addEventListener("click", jumpToSelected);
  $("c-test").addEventListener("click", testDelay);
  $("c-back").addEventListener("click", () => {
    state.selectedTabId = null;
    poll(true);
  });
  $("t-search").addEventListener("input", event => {
    state.searches.tabs = event.target.value;
    renderTabs();
  });
  $("a-search").addEventListener("input", event => {
    state.searches.all = event.target.value;
    renderAll();
  });
  $("a-others").addEventListener("change", event => {
    state.includeOthers = event.target.checked;
    poll(true);
  });
}

(async function init() {
  bind();
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.id) {
    setText($("api-label"), "未在扩展中运行");
    renderNodeCard(null);
    return;
  }
  try {
    state.popupInterval = normalizeSettings(await chrome.storage.local.get(DEFAULTS)).popupInterval;
  } catch (error) {
    // 读取失败就用默认间隔
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) poll(true);
  });
  poll(true);
})();
