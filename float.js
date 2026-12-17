"use strict";

/*
 * Proxy Indicator — 网页悬浮球（内容脚本，只在顶层框架运行）。
 *
 * 数据：页面可见时定时向后台要本标签页的摘要（GET_DATA view = "float"），不直接请求 Controller，
 *       所以悬浮球显示的节点和工具栏图标始终是同一个来源。
 * 界面：挂在 <html> 下的一个宿主元素 + closed Shadow DOM，样式用 adoptedStyleSheets。
 *       页面的样式影响不到它，页面的脚本也读不到它里面的内容（节点名、延迟不会暴露给网页）。
 *
 * common.js 先于本文件注入同一个隔离环境，里面声明的函数直接可用。为避免和它们重名，
 * 本文件的变量都包在下面的立即执行函数里。
 */

(() => {
  const HOST_ATTR = "data-pi-float";
  const FLOAT_KEYS = [
    "floatEnabled", "floatMode", "floatSide", "floatY", "floatInterval", "floatTraffic", "floatAutoHide", "floatBlocklist"
  ];
  const EDGE_GAP = 8;          // 悬浮球与窗口上下边缘的最小距离
  const DRAG_THRESHOLD = 4;    // 移动超过这么多像素算拖动，不算点击
  const MOVE_KEY_STEP = 16;    // 用方向键移动的步长
  const TOAST_MS = 3200;
  const SEND_TIMEOUT_MS = 8000;
  const DEFAULT_AUTO_HIDE = 10;

  const CSS = `
:host {
  all: initial;
  position: fixed;
  top: 50%;
  right: 0;
  z-index: 2147483647;
  color-scheme: light dark;
  font-family: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, sans-serif;
  font-size: 12px;
  line-height: 1.35;
  color: var(--pi-text);
  -webkit-text-fill-color: currentColor;
  cursor: default;
  pointer-events: auto;
  visibility: visible;
  transition: transform .18s ease;

  /* token 与 shared.css 保持一致。:root 在 Shadow DOM 里不生效，所以定义在 :host 上。 */
  --pi-surface: #ffffff;
  --pi-border: #e2e7ee;
  --pi-text: #17223a;
  --pi-text-2: #4f5d75;
  --pi-chip: #eef1f6;
  --pi-hover: #eef1f6;
  --pi-accent: #3978e8;
  --pi-ok: #128a5c;
  --pi-warn: #b4730c;
  --pi-bad: #cf4444;
  --pi-idle: #8a95a8;
  --pi-shadow: 0 2px 10px rgba(16, 24, 40, .16), 0 1px 2px rgba(16, 24, 40, .12);
}
@media (prefers-color-scheme: dark) {
  :host {
    --pi-surface: #1d232d;
    --pi-border: #435062;
    --pi-text: #e7ecf4;
    --pi-text-2: #b6c0d1;
    --pi-chip: #262e3a;
    --pi-hover: #262e3a;
    --pi-accent: #5f96f0;
    --pi-ok: #43c08c;
    --pi-warn: #e2a43c;
    --pi-bad: #f07070;
    --pi-idle: #7f8a9c;
    --pi-shadow: 0 2px 10px rgba(0, 0, 0, .45), 0 1px 2px rgba(0, 0, 0, .4);
  }
}

.ball {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  height: 40px;
  max-width: 260px;
  padding: 0 10px 0 7px;
  background: var(--pi-surface);
  border: 1px solid var(--pi-border);
  border-radius: 12px;
  box-shadow: var(--pi-shadow);
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  transition: background-color .15s ease;
}
.ball:focus-visible {
  outline: 2px solid var(--pi-accent);
  outline-offset: 2px;
}
/* 贴边的一侧是平的，看起来像挂在页面边缘上。 */
:host([data-side="right"]) .ball {
  border-top-right-radius: 3px;
  border-bottom-right-radius: 3px;
  border-right-color: transparent;
}
:host([data-side="left"]) .ball {
  border-top-left-radius: 3px;
  border-bottom-left-radius: 3px;
  border-left-color: transparent;
}

/* 极小：只有一个图标。 */
:host([data-mode="minimal"]) .ball {
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border-color: var(--pi-border);
  border-radius: 50%;
}
:host([data-mode="minimal"]) .body { display: none; }
.mini-dot {
  display: none;
}
:host([data-mode="minimal"]) .mini-dot {
  position: absolute;
  right: -1px;
  bottom: -1px;
  display: block;
  width: 9px;
  height: 9px;
  border: 2px solid var(--pi-surface);
  border-radius: 50%;
  background: var(--pi-idle);
  box-sizing: content-box;
}

.flag {
  flex: none;
  width: 24px;
  height: 24px;
}
.flag img {
  display: block;
  width: 24px;
  height: 24px;
}
:host([data-mode="minimal"]) .flag,
:host([data-mode="minimal"]) .flag img {
  width: 22px;
  height: 22px;
}

.body {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  justify-content: center;
  min-width: 0;
}
.line1 {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--pi-idle);
}
.ball[data-tone="ok"] .dot,
.ball[data-tone="ok"] .mini-dot { background: var(--pi-ok); }
.ball[data-tone="error"] .dot,
.ball[data-tone="error"] .mini-dot { background: var(--pi-bad); }
.ball[data-tone="wait"] .dot { animation: pi-blink 1s ease-in-out infinite; }

.code {
  flex: none;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--pi-chip);
  color: var(--pi-text-2);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: .02em;
}
.code:empty { display: none; }
.title {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 600;
}
.line2 {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-top: 1px;
  white-space: nowrap;
  color: var(--pi-text-2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.line2 > :empty { display: none; }
.delay { color: inherit; }
.delay[data-tone="good"] { color: var(--pi-ok); font-weight: 600; }
.delay[data-tone="fair"] { color: var(--pi-warn); font-weight: 600; }
.delay[data-tone="poor"] { color: var(--pi-bad); font-weight: 600; }
/* 太旧的延迟照常显示，但不再按数值着色。 */
.delay[data-tone="poor"][data-stale="true"],
.delay[data-tone="fair"][data-stale="true"],
.delay[data-tone="good"][data-stale="true"] { color: inherit; font-weight: 400; }
.traffic {
  display: flex;
  gap: 8px;
}
.note {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
}
.ball.muted .title,
.ball.muted .flag,
.ball.muted .dot { opacity: .62; }
.ball.muted .delay { color: inherit; font-weight: 400; }

/* 贴边隐藏：整体移出屏幕，只留 5px，颜色跟随状态。 */
:host([data-shown="docked"]) { transform: translateX(var(--pi-shift)); }
:host([data-shown="docked"][data-side="right"]) { --pi-shift: calc(100% - 5px); }
:host([data-shown="docked"][data-side="left"]) { --pi-shift: calc(-100% + 5px); }
:host([data-shown="docked"]) .ball {
  border-color: transparent;
  background: var(--pi-idle);
  box-shadow: none;
}
:host([data-shown="docked"]) .ball[data-tone="ok"] { background: var(--pi-ok); }
:host([data-shown="docked"]) .ball[data-tone="error"] { background: var(--pi-bad); }
/* 贴边时露出的部分太窄，不容易碰到，在它旁边放一条透明的感应区。 */
.hit {
  display: none;
  position: absolute;
  top: -8px;
  bottom: -8px;
  width: 16px;
}
:host([data-side="right"]) .hit { left: -11px; }
:host([data-side="left"]) .hit { right: -11px; }
:host([data-shown="docked"]) .hit { display: block; }

/* 出错时贴边的细条闪两下，提醒用户但不弹出来打扰。 */
.ball[data-flash] { animation: pi-flash .45s ease-in-out 2; }

:host([data-dragging]),
:host([data-dragging]) .ball { transition: none; }
:host([data-dragging]) .ball { cursor: grabbing; }

.panel {
  position: absolute;
  top: 0;
  z-index: 1;
  border: 1px solid var(--pi-border);
  border-radius: 10px;
  background: var(--pi-surface);
  box-shadow: var(--pi-shadow);
  color: var(--pi-text);
}
:host([data-side="right"]) .panel { right: calc(100% + 6px); }
:host([data-side="left"]) .panel { left: calc(100% + 6px); }
.menu {
  min-width: 204px;
  padding: 4px;
}
.menu button {
  all: initial;
  display: block;
  box-sizing: border-box;
  width: 100%;
  padding: 6px 10px;
  border-radius: 6px;
  color: var(--pi-text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.35;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
.menu button:hover,
.menu button:focus-visible {
  outline: none;
  background: var(--pi-hover);
}
.menu button:disabled {
  color: var(--pi-idle);
  cursor: default;
}
.menu button:disabled:hover { background: none; }
.menu hr {
  all: initial;
  display: block;
  height: 1px;
  margin: 4px 6px;
  background: var(--pi-border);
}
.toast {
  max-width: 280px;
  padding: 6px 10px;
  border-color: transparent;
  background: var(--pi-text);
  color: var(--pi-surface);
  font-size: 11px;
}
[hidden] { display: none !important; }

@media print {
  :host { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  :host,
  .ball { transition: none; }
  .ball[data-tone="wait"] .dot,
  .ball[data-flash] { animation: none; }
}
@keyframes pi-blink {
  50% { opacity: .25; }
}
@keyframes pi-flash {
  50% { filter: brightness(1.7); }
}
`;

  // 结构是固定的，动态内容一律用 textContent 写入。
  const MARKUP = `
<div class="ball" role="button" tabindex="0">
  <span class="flag"><img alt="" draggable="false"></span>
  <span class="mini-dot"></span>
  <span class="body">
    <span class="line1"><span class="dot"></span><span class="code"></span><span class="title"></span></span>
    <span class="line2"><span class="delay"></span><span class="traffic"><span class="down"></span><span class="up"></span></span><span class="note"></span></span>
  </span>
</div>
<span class="hit"></span>
<div class="panel menu" role="menu" hidden></div>
<div class="panel toast" role="status" hidden></div>
`;

  const state = {
    settings: null,       // 与悬浮球有关的设置（normalizeSettings 的子集）
    mounted: false,
    busy: false,          // 正在等后台的响应
    shown: "shown",       // shown = 展开；docked = 贴边隐藏
    tone: "",             // 上一次渲染的状态
    tab: null,            // 最近一次拿到的本标签页摘要
    top: 0,               // 悬浮球当前的 top（像素）
    hovered: false,
    dragging: false,
    menuOpen: false,
    drag: null,
    suppressClick: false, // 拖动结束后紧跟的那次 click 不算点击
    prev: null,           // 上一次的流量累计值，用来算网速
    timer: 0,
    hideTimer: 0,
    toastTimer: 0,
    flashTimer: 0
  };

  let host = null;
  let ui = null;
  let observer = null;    // 监听页面可用尺寸的变化
  const listeners = typeof AbortController === "function" ? new AbortController() : null;

  // ------------------------------------------------------------------ 小工具

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function setAttr(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  }

  function alive() {
    return !!(chrome && chrome.runtime && chrome.runtime.id);
  }

  function send(message) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), SEND_TIMEOUT_MS);
      const done = (action, value) => {
        clearTimeout(timer);
        action(value);
      };
      const settle = (error, response) => {
        if (error) done(reject, new Error(error.message || "message failed"));
        else done(resolve, response);
      };
      try {
        chrome.runtime.sendMessage(message, response => settle(chrome.runtime.lastError, response));
      } catch (error) {
        done(reject, error);
      }
    });
  }

  function siteHost() {
    return location.hostname.toLowerCase().replace(/^www\./, "");
  }

  function viewHeight() {
    return document.documentElement.clientHeight || window.innerHeight;
  }

  /**
   * body 自己当滚动容器时，它内侧那条竖向滚动条的宽度。靠右时让开它。
   * 挂在 <html> 上的滚动条不用管：固定定位的 right: 0 本来就落在滚动条左侧，再让一次会离边缘多出一截。
   */
  function scrollbarWidth() {
    const body = document.body;
    if (!body || !body.clientWidth) return 0;
    const overflow = getComputedStyle(body).overflowY;
    if (overflow !== "auto" && overflow !== "scroll") return 0;
    return Math.max(0, body.offsetWidth - body.clientWidth);
  }

  function ballHeight() {
    return (host && host.offsetHeight) || (state.settings && state.settings.floatMode === "minimal" ? 32 : 40);
  }

  /** 悬浮球上下可移动的范围（像素）。floatY 是这个范围里的比例。 */
  function dragRange() {
    return Math.max(0, viewHeight() - ballHeight() - EDGE_GAP * 2);
  }

  function intervalMs() {
    const own = Number(state.settings && state.settings.floatInterval) || 0;
    if (own >= 1000) return own;
    // 跟随后台刷新：后台关闭定时刷新时也保证至少每 30 秒更新一次。
    const seconds = Number(state.settings && state.settings.backgroundInterval) || 30;
    return Math.max(5, seconds) * 1000;
  }

  /** 当前显示的是哪个节点（有活动连接时是当前节点，否则是最近一次观测到的节点）。 */
  function leafName(tab) {
    if (!tab) return "";
    if (tab.state === "connected") return tab.leaf || "";
    if (tab.state === "idle" && tab.previous) return tab.previous.leaf || "";
    return "";
  }

  function isProxyNode(tab) {
    if (!tab) return false;
    const node = tab.state === "connected" ? tab.node : tab.state === "idle" && tab.previous ? tab.previous.node : null;
    return !!(node && node.kind === "proxy");
  }

  // ------------------------------------------------------------------ 设置

  async function readSettings() {
    try {
      const all = normalizeSettings(await chrome.storage.local.get(DEFAULTS));
      const picked = {};
      for (const key of FLOAT_KEYS) picked[key] = all[key];
      picked.backgroundInterval = all.backgroundInterval;
      state.settings = picked;
    } catch (error) {
      state.settings = null;
    }
  }

  function applySettings() {
    const settings = state.settings;
    if (!settings || !host) return;
    if (!settings.floatEnabled || isFloatBlocked(location.hostname, settings.floatBlocklist)) {
      unmount();
      return;
    }
    mount();
    layout();
    armAutoHide();
    pollSoon();
  }

  async function patchSettings(patch) {
    Object.assign(state.settings, patch);
    applySettings();
    try {
      await chrome.storage.local.set(patch);
    } catch (error) {
      toast("设置没有保存成功，请到设置页重试");
    }
  }

  function onStorageChanged(changes, area) {
    if (area !== "local" || !FLOAT_KEYS.some(key => key in changes)) return;
    readSettings().then(applySettings);
  }

  // ------------------------------------------------------------------ 挂载与布局

  function build() {
    host = document.createElement("div");
    host.setAttribute(HOST_ATTR, "");
    // closed：页面的脚本拿不到这个 root，也就读不到里面的节点名和延迟。
    const root = host.attachShadow({ mode: "closed" });
    if (typeof CSSStyleSheet === "function" && CSSStyleSheet.prototype.replaceSync) {
      // adoptedStyleSheets 不受页面 CSP 约束；换成 <style> 元素在严格的站点上会被拦掉。
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];
    } else {
      const style = document.createElement("style");
      style.textContent = CSS;
      root.appendChild(style);
    }
    root.innerHTML = MARKUP;
    ui = {
      ball: root.querySelector(".ball"),
      img: root.querySelector(".flag img"),
      code: root.querySelector(".code"),
      title: root.querySelector(".title"),
      delay: root.querySelector(".delay"),
      traffic: root.querySelector(".traffic"),
      down: root.querySelector(".down"),
      up: root.querySelector(".up"),
      note: root.querySelector(".note"),
      menu: root.querySelector(".menu"),
      toast: root.querySelector(".toast")
    };
    // closed 的 root 不能再用 host.shadowRoot 取到，所以在这里传进去。
    bind(root);
  }

  function mount() {
    if (state.mounted) return;
    state.mounted = true;
    state.prev = null;
    setShown("shown");
    // 挂在 <html> 下而不是 <body> 下：body 带 transform 的站点更多。
    document.documentElement.appendChild(host);
  }

  function unmount() {
    state.mounted = false;
    clearTimeout(state.timer);
    clearTimeout(state.hideTimer);
    state.timer = 0;
    state.hideTimer = 0;
    closeMenu();
    hideToast();
    state.hovered = false;
    state.prev = null;
    if (host) host.remove();
  }

  /** 扩展被重新加载或禁用后，这个内容脚本就失效了：把悬浮球收掉，不再做任何事。 */
  function teardown() {
    unmount();
    try {
      chrome.storage.onChanged.removeListener(onStorageChanged);
    } catch (error) {
      // ignore
    }
    if (listeners) listeners.abort();
    if (observer) observer.disconnect();
  }

  function layout() {
    const settings = state.settings;
    if (!settings || !host) return;
    host.dataset.mode = settings.floatMode;
    host.dataset.side = settings.floatSide;
    if (settings.floatSide === "right") {
      host.style.left = "auto";
      host.style.right = `${scrollbarWidth()}px`;
    } else {
      host.style.right = "auto";
      host.style.left = "0";
    }
    if (!state.dragging) setTop(EDGE_GAP + settings.floatY * dragRange());
  }

  function setTop(top) {
    state.top = top;
    host.style.top = `${Math.round(top)}px`;
  }

  // ------------------------------------------------------------------ 轮询与渲染

  /** 让下一次请求尽快发生；正在等响应时，那一次结束后会按新的间隔继续。 */
  function pollSoon() {
    if (!state.mounted || state.busy) return;
    clearTimeout(state.timer);
    tick();
  }

  async function tick() {
    clearTimeout(state.timer);
    state.timer = 0;
    if (!state.mounted || state.busy || document.visibilityState === "hidden") return;
    state.busy = true;
    try {
      const res = await send({ type: "GET_DATA", view: "float" });
      if (state.mounted) render(res || null);
    } catch (error) {
      // 扩展已失效（被重新加载）；其他错误（偶发的消息失败）留着下一轮再试。
      if (!alive()) teardown();
    } finally {
      state.busy = false;
    }
    if (state.mounted && !state.timer && document.visibilityState !== "hidden") {
      state.timer = setTimeout(tick, intervalMs());
    }
  }

  function tooltipFor(tab, model) {
    if (model.tone === "error") {
      return `Proxy Indicator：连接失败\n${model.note}\n点击打开弹窗查看详情`;
    }
    const current = tab && tab.state === "connected" ? tab : null;
    const previous = tab && tab.state === "idle" ? tab.previous : null;
    const node = current ? current.node : previous ? previous.node : null;
    const leaf = current ? current.leaf : previous ? previous.leaf : "";
    const lines = [model.tone === "wait" ? "Proxy Indicator：检测中…" : `${(node && node.code) || "PROXY"} · ${leaf}`];
    const chain = formatChain(current ? current.chains : previous ? previous.chains : []);
    if (chain) lines.push(chain);
    if (model.note) lines.push(model.note);
    if (current) {
      const rule = current.rulePayload ? `${current.rule}: ${current.rulePayload}` : current.rule;
      lines.push(`${current.activeCount} 个连接${rule ? ` · ${rule}` : ""}`);
    }
    if (model.delay) {
      lines.push(`延迟 ${delayText(model.delay)}${model.delay.ms > 0 ? ` · ${delayNote(model.delay)}` : ""}`);
    }
    if (current) lines.push(`流量 ↓ ${formatBytes(current.download)} · ↑ ${formatBytes(current.upload)}`);
    lines.push("点击查看详情 · 右键打开菜单");
    return lines.join("\n");
  }

  function render(res) {
    const settings = state.settings;
    const tab = res && res.tab ? res.tab : null;
    const apiError = res && res.ok === false && res.api ? String(res.api.message || "") : "";
    const model = floatModel(tab, apiError);
    const current = tab && tab.state === "connected" ? tab : null;
    state.tab = tab;

    // 网速：只在同一个节点的连续两次“有活动连接”之间算，换页面、换节点后从头来。
    const sample = tab && res.at
      ? { at: res.at, download: tab.download, upload: tab.upload, state: tab.state, leaf: tab.leaf }
      : null;
    const previous = state.prev;
    const rate = current && previous && sample && previous.state === "connected" && previous.leaf === tab.leaf
      ? rateBetween(previous, sample, intervalMs() * 3)
      : null;
    state.prev = sample;

    ui.ball.dataset.tone = model.tone;
    ui.ball.classList.toggle("muted", model.muted);
    setAttr(ui.img, "src", chrome.runtime.getURL(`icons/${model.icon}-32.png`));
    setText(ui.code, model.code);
    setText(ui.title, model.title);

    setText(ui.delay, model.delay ? delayText(model.delay) : "");
    setAttr(ui.delay, "data-tone", model.delay ? delayTone(model.delay) : "");
    setAttr(ui.delay, "data-stale", model.delay && isDelayStale(model.delay) ? "true" : "false");
    ui.traffic.hidden = !current;
    if (current) {
      // 网速还没算出来（页面刚打开、刚切回来）时只显示破折号，不带单位。
      const total = settings.floatTraffic === "total";
      const amount = value => (value === null ? "—" : total ? formatBytes(value) : `${formatBytes(value)}/s`);
      setText(ui.down, `↓ ${amount(total ? current.download : rate ? rate.down : null)}`);
      setText(ui.up, `↑ ${amount(total ? current.upload : rate ? rate.up : null)}`);
    }
    setText(ui.note, model.note);

    const tooltip = tooltipFor(tab, model);
    setAttr(ui.ball, "title", tooltip);
    setAttr(ui.ball, "aria-label", tooltip);

    // 贴边时出错了：细条闪两下。
    if (model.tone === "error" && state.tone !== "error" && state.shown === "docked") flash();
    state.tone = model.tone;
  }

  function flash() {
    ui.ball.setAttribute("data-flash", "");
    clearTimeout(state.flashTimer);
    state.flashTimer = setTimeout(() => ui.ball.removeAttribute("data-flash"), 2000);
  }

  // ------------------------------------------------------------------ 展开 / 贴边

  function setShown(shown) {
    state.shown = shown;
    if (host) host.dataset.shown = shown;
  }

  /** 重新开始“闲置后贴边”的计时。悬停、拖动、菜单打开期间不计时。 */
  function armAutoHide() {
    clearTimeout(state.hideTimer);
    state.hideTimer = 0;
    const seconds = Number(state.settings && state.settings.floatAutoHide) || 0;
    if (!seconds || !state.mounted || state.shown !== "shown") return;
    if (state.hovered || state.dragging || state.menuOpen) return;
    state.hideTimer = setTimeout(() => {
      state.hideTimer = 0;
      if (state.hovered || state.dragging || state.menuOpen) return;
      setShown("docked");
    }, seconds * 1000);
  }

  function onPointerEnter() {
    state.hovered = true;
    clearTimeout(state.hideTimer);
    state.hideTimer = 0;
    if (!state.dragging) setShown("shown");
  }

  function onPointerLeave() {
    state.hovered = false;
    armAutoHide();
  }

  // ------------------------------------------------------------------ 点击 / 拖动 / 键盘

  async function openPopup() {
    try {
      const res = await send({ type: "OPEN_POPUP" });
      if (!res || !res.ok) toast((res && res.message) || "未能打开弹窗，请点击工具栏图标");
    } catch (error) {
      toast(alive() ? "未能打开弹窗，请点击工具栏图标" : "扩展已重新加载，请刷新页面");
    }
  }

  function onClick(event) {
    if (event.button !== 0) return;
    if (state.suppressClick) {
      state.suppressClick = false;
      return;
    }
    if (state.menuOpen) {
      closeMenu(true);
      return;
    }
    openPopup();
  }

  function onDragStart(event) {
    if (event.button !== 0 || state.menuOpen) return;
    // 新的一次按下开始：上一次拖动留下的“吞掉 click”标记不应该再生效。
    state.suppressClick = false;
    const top = host.getBoundingClientRect().top;
    state.drag = { id: event.pointerId, startY: event.clientY, startTop: top, moved: false };
    try {
      ui.ball.setPointerCapture(event.pointerId);
    } catch (error) {
      // ignore
    }
  }

  function onDragMove(event) {
    const drag = state.drag;
    if (!drag || event.pointerId !== drag.id) return;
    const delta = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.abs(delta) < DRAG_THRESHOLD) return;
      drag.moved = true;
      state.dragging = true;
      host.dataset.dragging = "";
      setShown("shown");
      clearTimeout(state.hideTimer);
    }
    setTop(clamp(drag.startTop + delta, EDGE_GAP, EDGE_GAP + dragRange()));
  }

  function onDragEnd(event) {
    const drag = state.drag;
    if (!drag || event.pointerId !== drag.id) return;
    state.drag = null;
    if (!drag.moved) return;
    state.dragging = false;
    delete host.dataset.dragging;
    state.suppressClick = true;
    const range = dragRange();
    const y = range > 0 ? clamp((state.top - EDGE_GAP) / range, 0, 1) : DEFAULTS.floatY;
    patchSettings({ floatY: Math.round(y * 1000) / 1000 });
    armAutoHide();
  }

  function onKey(event) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat) openPopup();
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      if (!event.repeat) toggleMenu();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const range = dragRange();
      const step = (event.key === "ArrowUp" ? -MOVE_KEY_STEP : MOVE_KEY_STEP) / (range || 1);
      const y = clamp(state.settings.floatY + step, 0, 1);
      patchSettings({ floatY: Math.round(y * 1000) / 1000 });
      armAutoHide();
    } else if (event.key === "Escape" && state.menuOpen) {
      event.preventDefault();
      closeMenu(true);
    }
  }

  // ------------------------------------------------------------------ 右键菜单

  function menuItems() {
    const settings = state.settings;
    const tab = state.tab;
    const item = (id, label, disabled) => ({ id, label, disabled });
    return [
      item("mode", settings.floatMode === "minimal" ? "切换为中等" : "切换为极小"),
      item("retest", "重新测延迟", !isProxyNode(tab)),
      item("autohide", settings.floatAutoHide ? "自动贴边隐藏：开" : "自动贴边隐藏：关"),
      { separator: true },
      item("hide", `在本站隐藏（${siteHost() || "本站"}）`),
      item("options", "打开设置")
    ];
  }

  function renderMenu() {
    ui.menu.textContent = "";
    for (const entry of menuItems()) {
      if (entry.separator) {
        ui.menu.appendChild(document.createElement("hr"));
        continue;
      }
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = entry.label;
      button.disabled = !!entry.disabled;
      button.dataset.id = entry.id;
      ui.menu.appendChild(button);
    }
  }

  function positionPanel(panel) {
    // 面板默认与悬浮球顶端对齐；放不下时改成与底端对齐，保证不出窗口。
    const room = viewHeight() - host.getBoundingClientRect().top - panel.offsetHeight - EDGE_GAP;
    panel.style.top = `${Math.round(Math.min(0, room))}px`;
  }

  function openMenu() {
    renderMenu();
    ui.menu.hidden = false;
    state.menuOpen = true;
    clearTimeout(state.hideTimer);
    setShown("shown");
    positionPanel(ui.menu);
    const first = ui.menu.querySelector("button:not(:disabled)");
    if (first) first.focus();
  }

  function closeMenu(restoreFocus) {
    if (!state.menuOpen) return;
    state.menuOpen = false;
    ui.menu.hidden = true;
    if (restoreFocus) ui.ball.focus();
    armAutoHide();
  }

  function toggleMenu() {
    if (state.menuOpen) closeMenu(true);
    else openMenu();
  }

  async function onMenuClick(event) {
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    const id = button.dataset.id;
    const settings = state.settings;
    if (id === "mode") {
      closeMenu(true);
      patchSettings({ floatMode: settings.floatMode === "minimal" ? "medium" : "minimal" });
    } else if (id === "autohide") {
      closeMenu(true);
      patchSettings({ floatAutoHide: settings.floatAutoHide ? 0 : DEFAULT_AUTO_HIDE });
    } else if (id === "hide") {
      closeMenu();
      patchSettings({ floatBlocklist: [...settings.floatBlocklist, siteHost()].filter(Boolean) });
    } else if (id === "options") {
      closeMenu();
      try {
        await chrome.runtime.openOptionsPage();
      } catch (error) {
        toast("无法打开设置页");
      }
    } else if (id === "retest") {
      closeMenu(true);
      retest();
    }
  }

  async function retest() {
    const name = leafName(state.tab);
    if (!name) return;
    toast("正在测试延迟…", 0);
    let text;
    try {
      const res = await send({ type: "TEST_DELAY", name });
      text = res && res.ok ? `延迟 ${res.ms} ms` : `测速失败：${(res && res.message) || "未知原因"}`;
    } catch (error) {
      text = "测速失败";
    }
    toast(text);
    pollSoon();
  }

  function toast(text, ms = TOAST_MS) {
    clearTimeout(state.toastTimer);
    ui.toast.textContent = text;
    ui.toast.hidden = false;
    positionPanel(ui.toast);
    setShown("shown");
    if (ms) state.toastTimer = setTimeout(hideToast, ms);
  }

  function hideToast() {
    clearTimeout(state.toastTimer);
    ui.toast.hidden = true;
    armAutoHide();
  }

  // ------------------------------------------------------------------ 事件绑定

  function bind(root) {
    // 悬浮球里的指针和键盘事件不交给页面，免得触发页面自己的点击、拖拽、右键菜单逻辑。
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "contextmenu", "keydown", "keyup"]) {
      root.addEventListener(type, event => event.stopPropagation());
    }

    host.addEventListener("pointerenter", onPointerEnter);
    host.addEventListener("pointerleave", onPointerLeave);
    ui.ball.addEventListener("pointerdown", onDragStart);
    ui.ball.addEventListener("pointermove", onDragMove);
    ui.ball.addEventListener("pointerup", onDragEnd);
    ui.ball.addEventListener("pointercancel", onDragEnd);
    ui.ball.addEventListener("click", onClick);
    ui.ball.addEventListener("contextmenu", event => {
      event.preventDefault();
      toggleMenu();
    });
    ui.ball.addEventListener("keydown", onKey);
    ui.menu.addEventListener("click", onMenuClick);

    window.addEventListener("resize", layout, { signal: listeners && listeners.signal });
    document.addEventListener("visibilitychange", onVisibility, { signal: listeners && listeners.signal });
    // 窗口可用尺寸变化时（比如滚动条出现或消失）重新定位。
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => layout());
      observer.observe(document.documentElement);
      if (document.body) observer.observe(document.body);
    }
    // 点到悬浮球以外的地方时收起菜单。
    window.addEventListener("pointerdown", event => {
      if (state.menuOpen && !event.composedPath().includes(host)) closeMenu();
    }, { capture: true, signal: listeners && listeners.signal });
    window.addEventListener("blur", () => closeMenu(), { signal: listeners && listeners.signal });

    chrome.storage.onChanged.addListener(onStorageChanged);
  }

  function onVisibility() {
    if (document.visibilityState === "hidden") {
      // 页面不可见时不用刷新；重新可见时会立刻取一次。
      clearTimeout(state.timer);
      state.timer = 0;
      closeMenu();
      return;
    }
    // 隐藏期间连接可能已经换了一批，网速从头算。
    state.prev = null;
    if (state.mounted) pollSoon();
  }

  // ------------------------------------------------------------------ 启动

  async function init() {
    if (!alive() || !chrome.storage || !chrome.storage.local) return;
    if (window.top !== window) return;
    build();
    await readSettings();
    applySettings();
  }

  init();
})();
