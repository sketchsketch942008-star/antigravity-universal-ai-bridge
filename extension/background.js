"use strict";

const HUB_URL = "ws://127.0.0.1:4545";
const TAB_ID = "ext-coordinator";
const ALARM_NAME = "ag-bridge-keepalive";
const RECONNECT_MS = 5000;

let ws = null;
let reconnectTimer = null;

function sendWs(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch (_) {
    return false;
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWs();
  }, RECONNECT_MS);
}

const DEDICATED_TABS_KEY = "ag_dedicated_tabs";
const KEEPALIVE_PORT = "ag-bridge-keepalive";
let dedicatedStoreQueue = Promise.resolve();

function getDedicatedStore() {
  return (chrome.storage && chrome.storage.session) ? chrome.storage.session : chrome.storage.local;
}

function readDedicatedTabs() {
  const store = getDedicatedStore();
  return new Promise((resolve) => {
    try {
      store.get([DEDICATED_TABS_KEY], (res) => {
        const raw = res && res[DEDICATED_TABS_KEY];
        resolve(raw && typeof raw === "object" ? { ...raw } : {});
      });
    } catch (_) {
      resolve({});
    }
  });
}

function writeDedicatedTabs(map) {
  const store = getDedicatedStore();
  return new Promise((resolve) => {
    try {
      store.set({ [DEDICATED_TABS_KEY]: map }, () => resolve());
    } catch (_) {
      resolve();
    }
  });
}

function updateDedicatedTabs(mutator) {
  const op = dedicatedStoreQueue.then(async () => {
    const map = await readDedicatedTabs();
    const res = await mutator(map);
    await writeDedicatedTabs(map);
    return res;
  });
  dedicatedStoreQueue = op.catch(() => {});
  return op;
}

async function setTabAutoDiscardable(tabId, autoDiscardable) {
  const numId = Number(tabId);
  if (tabId == null || !Number.isFinite(numId)) return;
  try {
    await chrome.tabs.update(numId, { autoDiscardable: Boolean(autoDiscardable) });
  } catch (_) {}
}

async function enforceDedicatedTabsNoDiscard() {
  const map = await readDedicatedTabs();
  for (const rec of Object.values(map)) {
    if (rec && rec.dedicated && rec.chromeTabId != null) {
      await setTabAutoDiscardable(rec.chromeTabId, false);
    }
  }
}

function ensureAlarm() {
  chrome.alarms.get(ALARM_NAME, (existing) => {
    if (!existing || existing.periodInMinutes !== 0.5) {
      chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
    }
  });
}

function extractVisibleDomInPage(selector, maxChars) {
  if (window.__AG_BRIDGE_PROVIDERS__ && typeof window.__AG_BRIDGE_PROVIDERS__.collectPageDom === "function") {
    return window.__AG_BRIDGE_PROVIDERS__.collectPageDom({ selector: selector || undefined, maxChars });
  }
  const cap = Math.max(200, Number(maxChars) || 12000);
  const root = selector
    ? document.querySelector(selector)
    : (document.querySelector("main, article, [role='main']") || document.body);
  const content = root
    ? String(root.innerText || root.textContent || "").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, cap)
    : "";
  const links = [];
  const media = [];
  const seen = Object.create(null);
  if (root) {
    for (const a of root.querySelectorAll("a[href]")) {
      if (links.length >= 100) break;
      const href = a.href || "";
      if (!/^https?:\/\//i.test(href) || seen[href]) continue;
      seen[href] = true;
      links.push({ url: href, text: String(a.innerText || a.textContent || a.title || "").trim().slice(0, 160) });
    }
    for (const img of root.querySelectorAll("img")) {
      const src = img.currentSrc || img.src || "";
      if (!src || seen[src] || src.startsWith("data:image/svg+xml")) continue;
      const w = Math.max(img.naturalWidth || 0, Math.round(img.getBoundingClientRect().width || 0));
      const h = Math.max(img.naturalHeight || 0, Math.round(img.getBoundingClientRect().height || 0));
      if ((w > 0 || h > 0) && Math.max(w, h) < 128) continue;
      seen[src] = true;
      media.push({ type: "image", url: src, alt: img.alt || "", title: img.title || "" });
    }
  }
  return { url: window.location.href, title: document.title || "", content, links, media };
}

const MEDIA_EXT_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif"
};

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

async function fetchUrlAsDataUrl(url, maxBytes = 15 * 1024 * 1024) {
  if (!/^https?:\/\//i.test(String(url || ""))) {
    throw new Error("Only http/https URLs are supported.");
  }
  const resp = await fetch(url, { credentials: "include" });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} fetching media`);
  }
  let mime = String(resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!mime.startsWith("image/")) {
    const m = String(url).match(/\.([a-z0-9]+)(?:[?#]|$)/i);
    const extMime = m ? MEDIA_EXT_MIME[m[1].toLowerCase()] : "";
    if ((!mime || mime === "application/octet-stream") && extMime) {
      mime = extMime;
    } else {
      throw new Error(`Unsupported media content-type: ${mime || "unknown"}`);
    }
  }
  const buf = await resp.arrayBuffer();
  if (!buf.byteLength || buf.byteLength > maxBytes) {
    throw new Error(`Media payload size out of bounds (${buf.byteLength} bytes)`);
  }
  return `data:${mime};base64,${arrayBufferToBase64(buf)}`;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === "AG_FETCH_MEDIA_BASE64") {
    fetchUrlAsDataUrl(msg.url, msg.maxBytes || 15 * 1024 * 1024)
      .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true;
  }

  if (msg.type === "AG_GET_TAB_STATE") {
    const chromeTabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
    if (chromeTabId == null) {
      sendResponse({ ok: true, chromeTabId: null, dedicated: false, bridgeTabId: "" });
      return false;
    }
    readDedicatedTabs().then(async (map) => {
      const rec = map[String(chromeTabId)];
      const dedicated = Boolean(rec && rec.dedicated);
      if (dedicated) await setTabAutoDiscardable(chromeTabId, false);
      sendResponse({
        ok: true,
        chromeTabId,
        dedicated,
        bridgeTabId: (rec && rec.bridgeTabId) || ""
      });
    });
    return true;
  }

  if (msg.type === "AG_SET_TAB_DEDICATED") {
    const chromeTabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;
    if (chromeTabId == null) {
      sendResponse({ ok: false, error: "No sender tab id available." });
      return false;
    }
    const dedicated = Boolean(msg.dedicated);
    updateDedicatedTabs(async (map) => {
      const key = String(chromeTabId);
      if (dedicated) {
        const prev = map[key] || {};
        const bridgeTabId = String(msg.bridgeTabId || prev.bridgeTabId || "");
        map[key] = { chromeTabId, bridgeTabId, dedicated: true, updatedAt: Date.now() };
        await setTabAutoDiscardable(chromeTabId, false);
        return map[key];
      }
      delete map[key];
      await setTabAutoDiscardable(chromeTabId, true);
      return null;
    }).then((rec) => {
      sendResponse({
        ok: true,
        chromeTabId,
        dedicated,
        bridgeTabId: (rec && rec.bridgeTabId) || ""
      });
    });
    return true;
  }

  return false;
});

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    updateDedicatedTabs((map) => {
      delete map[String(tabId)];
    });
  });
}

if (chrome.runtime && chrome.runtime.onConnect) {
  chrome.runtime.onConnect.addListener((port) => {
    if (!port || port.name !== KEEPALIVE_PORT) return;
    const senderTabId = port.sender && port.sender.tab ? port.sender.tab.id : null;
    if (senderTabId != null) {
      readDedicatedTabs().then((map) => {
        const rec = map[String(senderTabId)];
        if (rec && rec.dedicated) setTabAutoDiscardable(senderTabId, false);
      });
    }
    port.onMessage.addListener((m) => {
      if (m && m.type === "ping") {
        try { port.postMessage({ type: "pong", ts: Date.now() }); } catch (_) {}
        connectWs();
      }
    });
    port.onDisconnect.addListener(() => {});
  });
}

function normalizeOriginPath(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ""));
    let p = u.pathname || "/";
    while (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    return u.origin + p;
  } catch (_) {
    return "";
  }
}

async function handleReloadTab(msg) {
  const { id, tabId, chromeTabId, url } = msg;
  try {
    let target = null;
    if (chromeTabId != null && chromeTabId !== "" && Number.isFinite(Number(chromeTabId))) {
      try {
        target = await chrome.tabs.get(Number(chromeTabId));
      } catch (_) {
        target = null;
      }
    }
    if (!target && url) {
      const allTabs = await chrome.tabs.query({});
      const exactUrl = String(url);
      const baseKey = normalizeOriginPath(exactUrl);
      target = allTabs.find((t) => t && t.id != null && t.url === exactUrl)
        || (baseKey ? allTabs.find((t) => t && t.id != null && normalizeOriginPath(t.url) === baseKey) : null)
        || null;
    }
    if (!target || target.id == null) {
      sendWs({ type: "tab:result", id, tabId: TAB_ID, ok: false, error: "Target tab not found for reload." });
      return;
    }
    const targetTabId = target.id;
    await updateDedicatedTabs((map) => {
      const prev = map[String(targetTabId)] || {};
      map[String(targetTabId)] = {
        chromeTabId: targetTabId,
        bridgeTabId: String(tabId || prev.bridgeTabId || ""),
        dedicated: true,
        updatedAt: Date.now()
      };
    });
    await setTabAutoDiscardable(targetTabId, false);
    await chrome.tabs.reload(targetTabId, { bypassCache: false });
    sendWs({ type: "tab:result", id, tabId: TAB_ID, ok: true, reloaded: true, chromeTabId: targetTabId });
  } catch (err) {
    sendWs({ type: "tab:result", id, tabId: TAB_ID, ok: false, error: String(err && err.message || err) });
  }
}

async function handleWakeTab(msg) {
  const { id, chromeTabId } = msg;
  const targetTabId = Number(chromeTabId);
  if (chromeTabId == null || chromeTabId === "" || !Number.isFinite(targetTabId)) {
    sendWs({ type: "tab:result", id, tabId: TAB_ID, ok: false, error: "Invalid chromeTabId." });
    return;
  }
  await setTabAutoDiscardable(targetTabId, false);
  try {
    await chrome.tabs.sendMessage(targetTabId, { type: "AG_KEEPALIVE_WAKE" });
  } catch (_) {}
  sendWs({ type: "tab:result", id, tabId: TAB_ID, ok: true });
}

async function handleCollectDom(msg) {
  const { id, urlPattern, selector, maxChars } = msg;
  try {
    const allTabs = await chrome.tabs.query({});
    const webTabs = allTabs.filter((t) => t.id != null && /^https?:\/\//i.test(t.url || ""));
    let target = null;
    if (urlPattern) {
      const needle = String(urlPattern).toLowerCase();
      const matches = webTabs.filter((t) => (t.url || "").toLowerCase().includes(needle));
      target = matches.find((t) => t.active) || matches[0] || null;
    } else {
      target = webTabs.find((t) => t.active) || webTabs[0] || null;
    }
    if (!target) {
      sendWs({ type: "tab:result", id, tabId: TAB_ID, ok: false, error: "No matching open http/https tab found." });
      return;
    }
    const injected = await chrome.scripting.executeScript({
      target: { tabId: target.id },
      func: extractVisibleDomInPage,
      args: [selector || "", Number(maxChars) || 12000]
    });
    const data = injected && injected[0] ? injected[0].result : null;
    if (!data) throw new Error("DOM extraction returned empty result.");
    if (Array.isArray(data.media) && data.media.length > 0) {
      let hydratedCount = 0;
      for (const item of data.media) {
        if (hydratedCount >= 4) break;
        if (!item || item.type !== "image" || item.dataUrl || !/^https?:\/\//i.test(item.url || "")) continue;
        try {
          const dataUrl = await fetchUrlAsDataUrl(item.url);
          const m = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
          if (m && dataUrl.length <= 22 * 1024 * 1024) {
            item.dataUrl = dataUrl;
            item.mimeType = m[1].toLowerCase();
            hydratedCount += 1;
          }
        } catch (_) {}
      }
    }
    sendWs({
      type: "tab:result",
      id,
      tabId: TAB_ID,
      ok: true,
      url: data.url,
      title: data.title,
      content: data.content,
      links: data.links,
      media: data.media
    });
  } catch (err) {
    sendWs({ type: "tab:result", id, tabId: TAB_ID, ok: false, error: String(err && err.message || err) });
  }
}

function handlePoolSnapshot(msg) {
  chrome.storage.local.set({ ag_last_pool_snapshot: msg });
  const summary = msg.poolSummary || {};
  const count = Array.isArray(summary.tabs)
    ? summary.tabs.length
    : (Number(summary.idleAiTabs ?? summary.idle) || 0) + (Number(summary.busyAiTabs ?? summary.busy) || 0);
  chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
  chrome.action.setBadgeBackgroundColor({ color: "#1f6feb" });
}

function connectWs() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  try {
    ws = new WebSocket(HUB_URL);
  } catch (_) {
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    sendWs({
      type: "tab:register",
      tabId: TAB_ID,
      kind: "extension_coordinator",
      platform: "extension",
      title: "Chrome Coordinator",
      url: "chrome-extension://coordinator"
    });
  };

  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    if (!msg || !msg.type) return;
    if (msg.type === "pool:snapshot") handlePoolSnapshot(msg);
    else if (msg.type === "collect_dom") handleCollectDom(msg);
    else if (msg.type === "reload_tab") handleReloadTab(msg);
    else if (msg.type === "wake_tab") handleWakeTab(msg);
  };

  ws.onerror = () => {
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      try { ws.close(); } catch (_) {}
    }
  };

  ws.onclose = () => {
    ws = null;
    scheduleReconnect();
  };
}

chrome.runtime.onInstalled.addListener(() => { ensureAlarm(); enforceDedicatedTabsNoDiscard(); connectWs(); });
chrome.runtime.onStartup.addListener(() => { ensureAlarm(); enforceDedicatedTabsNoDiscard(); connectWs(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === ALARM_NAME) {
    enforceDedicatedTabsNoDiscard();
    connectWs();
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || tab.id == null || !/^https?:\/\//i.test(tab.url || "")) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["providers.js", "hud.js", "content.js"]
    });
    await chrome.tabs.sendMessage(tab.id, { type: "AG_MOUNT_COLLECTOR" });
  } catch (_) {}
});

ensureAlarm();
enforceDedicatedTabsNoDiscard();
connectWs();
