"use strict";

/*
 * Proxy Indicator — 设置页。
 * 表单一处维护（form），改动了什么由“保存设置”统一写入 chrome.storage.local；
 * 后台的 storage.onChanged 会重新读取并刷新定时器与工具栏。
 */

const $ = id => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setHidden(node, hidden) {
  if (node.hidden !== !!hidden) node.hidden = !!hidden;
}

const ICON_UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 6-6 6 6"/></svg>';
const ICON_DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 10 6 6 6-6"/></svg>';

let mappings = [];      // 当前编辑中的映射规则（尚未保存）
let savedSnapshot = "";
let nodes = [];         // /providers/proxies 读到的真实节点
let nextRuleId = 1;

// ---------------------------------------------------------------- 读写表单

function readForm() {
  return {
    controller: $("controller").value.trim(),
    secret: $("secret").value.trim(),
    popupInterval: Number($("popup-interval").value) || DEFAULTS.popupInterval,
    backgroundInterval: Number($("background-interval").value) || 0,
    badgeText: $("badge-text").checked,
    regionMappings: mappings.map(item => ({ pattern: item.pattern, region: item.region })),
    floatEnabled: $("float-enabled").checked,
    floatMode: $("float-mode").value,
    floatTraffic: $("float-traffic").value,
    floatSide: $("float-side").value,
    floatInterval: Number($("float-interval").value) || 0,
    floatAutoHide: Number($("float-autohide").value) || 0,
    floatBlocklist: $("float-blocklist").value.split("\n").map(line => line.trim()).filter(Boolean)
  };
}

function fillForm(settings) {
  $("controller").value = settings.controller;
  $("secret").value = settings.secret;
  $("popup-interval").value = String(settings.popupInterval);
  $("background-interval").value = String(settings.backgroundInterval);
  $("badge-text").checked = settings.badgeText;
  $("float-enabled").checked = settings.floatEnabled;
  $("float-mode").value = settings.floatMode;
  $("float-traffic").value = settings.floatTraffic;
  $("float-side").value = settings.floatSide;
  $("float-interval").value = String(settings.floatInterval);
  $("float-autohide").value = String(settings.floatAutoHide);
  $("float-blocklist").value = settings.floatBlocklist.join("\n");
  mappings = settings.regionMappings.map(item => ({ ...item, id: nextRuleId++ }));
}

function snapshot() {
  return JSON.stringify(readForm());
}

function refreshDirty() {
  setHidden($("dirty-note"), snapshot() === savedSnapshot);
}

/** 校验并写入设置。成功返回规范化后的设置，失败返回 null。 */
async function save() {
  const check = validateController($("controller").value);
  if (!check.ok) {
    showResult("error", check.message);
    $("controller").focus();
    return null;
  }
  const value = readForm();
  value.controller = check.value;
  await chrome.storage.local.set(value);
  const settings = normalizeSettings(value);
  fillForm(settings);
  savedSnapshot = snapshot();
  refreshDirty();
  renderMappings();
  if (!$("nodes-panel").hidden) renderNodes();
  return settings;
}

function showResult(kind, message) {
  const node = $("test-result");
  node.className = `notice ${kind}`;
  setText(node, message);
}

// ---------------------------------------------------------------- 映射规则

function regionTag(code) {
  const tag = el("span", "region-tag");
  const region = REGION_BY_CODE.get(code);
  if (region) {
    const img = document.createElement("img");
    img.src = `icons/${region.icon}-32.png`;
    img.alt = "";
    img.width = 16;
    img.height = 16;
    tag.append(img, el("span", "", `${region.code} ${region.name}`));
  } else {
    tag.append(el("span", "muted", "未知地区"));
  }
  return tag;
}

function iconButton(title, svg, onClick) {
  const button = el("button", "icon-btn");
  button.type = "button";
  button.title = title;
  button.setAttribute("aria-label", title);
  button.innerHTML = svg; // 固定的图标，不含动态内容
  button.addEventListener("click", onClick);
  return button;
}

function renderMappings() {
  const list = $("map-list");
  list.replaceChildren();
  setHidden($("map-empty"), mappings.length > 0);

  mappings.forEach((item, index) => {
    const row = el("div", "map-row");
    const up = iconButton("上移", ICON_UP, () => moveMapping(index, -1));
    const down = iconButton("下移", ICON_DOWN, () => moveMapping(index, 1));
    up.disabled = index === 0;
    down.disabled = index === mappings.length - 1;
    const remove = el("button", "btn small danger", "删除");
    remove.type = "button";
    remove.addEventListener("click", () => {
      mappings.splice(index, 1);
      renderMappings();
      refreshDirty();
    });
    row.append(up, down, el("span", "map-pattern", item.pattern), regionTag(item.region), remove);
    list.append(row);
  });
}

function moveMapping(index, offset) {
  const target = index + offset;
  if (target < 0 || target >= mappings.length) return;
  [mappings[index], mappings[target]] = [mappings[target], mappings[index]];
  renderMappings();
  refreshDirty();
}

function addMapping(pattern, region) {
  pattern = String(pattern || "").trim();
  if (!pattern) return false;
  if (mappings.some(item => item.pattern.toLowerCase() === pattern.toLowerCase())) {
    showResult("error", `已经有一条匹配“${pattern}”的规则。`);
    return false;
  }
  mappings.push({ pattern, region, id: nextRuleId++ });
  renderMappings();
  refreshDirty();
  return true;
}

// ---------------------------------------------------------------- 节点选择器

function renderNodes() {
  const query = $("nodes-search").value.trim().toLowerCase();
  const enriched = nodes.map(node => {
    const hit = detectRegion(node.name, mappings);
    return { ...node, code: hit ? hit.code : "", manual: !!hit && hit.source === "manual" };
  });
  const unknown = enriched.filter(node => !node.code).length;
  // 识别不出地区的排在前面，方便逐个处理。
  const list = enriched
    .filter(node => !query || node.name.toLowerCase().includes(query) || node.provider.toLowerCase().includes(query))
    .sort((a, b) => (a.code ? 1 : 0) - (b.code ? 1 : 0) || a.name.localeCompare(b.name, "zh-Hans-CN"));

  setText($("nodes-summary"), `共 ${nodes.length} 个节点 · ${unknown} 个识别不出地区`);

  const container = $("nodes-list");
  container.replaceChildren();
  for (const node of list) {
    const row = el("div", `node-row${node.code ? "" : " unknown"}`);
    const img = document.createElement("img");
    img.src = `icons/${node.code ? REGION_BY_CODE.get(node.code).icon : "proxy"}-32.png`;
    img.alt = "";
    const name = el("div", "node-name", node.name);
    name.title = node.name;
    name.append(el("span", "node-provider", node.provider));
    const status = el("div", "node-status", node.code
      ? `识别为 ${node.code}${node.manual ? "（手动）" : ""}`
      : "未识别");

    const select = el("select", "input");
    for (const region of REGIONS) {
      const option = el("option", "", `${region.code} ${region.name}`);
      option.value = region.code;
      select.append(option);
    }
    select.value = node.code || "US";

    const use = el("button", "btn small ghost", "使用");
    use.type = "button";
    use.addEventListener("click", () => {
      if (addMapping(node.name, select.value)) showResult("ok", `已添加规则：包含“${node.name}” → ${select.value}。记得保存设置。`);
      renderNodes();
    });

    row.append(img, name, status, select, use);
    container.append(row);
  }
}

async function loadNodes() {
  const check = validateController($("controller").value);
  if (!check.ok) {
    showResult("error", check.message);
    $("controller").focus();
    return;
  }
  const button = $("load-nodes");
  button.disabled = true;
  setText(button, "读取中…");
  try {
    const data = await mihomoGet({ ...readForm(), controller: check.value }, "/providers/proxies", 6000);
    nodes = listProviderNodes(data, []);
    setHidden($("nodes-panel"), nodes.length === 0);
    renderNodes();
    showResult("ok", nodes.length ? `读取到 ${nodes.length} 个节点。` : "Controller 里没有订阅节点。");
  } catch (error) {
    showResult("error", `读取节点失败：${describeMihomoError(error)}`);
  } finally {
    button.disabled = false;
    setText(button, "从 Mihomo 读取节点");
  }
}

// ---------------------------------------------------------------- 事件

function bind() {
  for (const region of REGIONS) {
    const option = el("option", "", `${region.code} ${region.name}`);
    option.value = region.code;
    $("map-region").append(option);
  }

  for (const id of [
    "controller", "secret", "popup-interval", "background-interval", "badge-text",
    "float-enabled", "float-mode", "float-traffic", "float-side", "float-interval", "float-autohide", "float-blocklist"
  ]) {
    $(id).addEventListener("input", refreshDirty);
    $(id).addEventListener("change", refreshDirty);
  }

  // 悬浮球右键菜单里的“在本站隐藏”会直接改站点列表；设置页开着时跟着更新，除非用户正在编辑这个输入框。
  if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.floatBlocklist) return;
      const box = $("float-blocklist");
      if (document.activeElement === box) return;
      box.value = normalizeBlocklist(changes.floatBlocklist.newValue).join("\n");
      refreshDirty();
    });
  }

  $("save").addEventListener("click", async () => {
    if (await save()) showResult("ok", "设置已保存。");
  });

  $("test").addEventListener("click", async () => {
    const button = $("test");
    button.disabled = true;
    showResult("", "正在连接…");
    try {
      const settings = await save();
      if (!settings) return;
      const data = await mihomoGet(settings, "/version", 4000);
      showResult("ok", `连接成功：Mihomo ${data && data.version ? data.version : "已响应"}`);
    } catch (error) {
      showResult("error", `连接失败：${describeMihomoError(error)}`);
    } finally {
      button.disabled = false;
    }
  });

  $("map-add").addEventListener("click", () => {
    const pattern = $("map-pattern").value;
    if (!pattern.trim()) {
      showResult("error", "请先填写要匹配的文字。");
      $("map-pattern").focus();
      return;
    }
    if (addMapping(pattern, $("map-region").value)) {
      $("map-pattern").value = "";
      showResult("ok", "已添加规则。记得保存设置。");
    }
    if (!$("nodes-panel").hidden) renderNodes();
  });
  $("map-pattern").addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("map-add").click();
    }
  });

  $("load-nodes").addEventListener("click", loadNodes);
  $("nodes-search").addEventListener("input", renderNodes);

  document.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "s") {
      event.preventDefault();
      $("save").click();
    }
  });
}

(async function init() {
  bind();
  if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.id) {
    showResult("error", "未在扩展中运行");
    return;
  }
  setText($("version"), `v${chrome.runtime.getManifest().version}`);
  try {
    fillForm(normalizeSettings(await chrome.storage.local.get(DEFAULTS)));
    savedSnapshot = snapshot();
    refreshDirty();
    renderMappings();
  } catch (error) {
    showResult("error", `读取设置失败：${error && error.message}`);
  }
})();
