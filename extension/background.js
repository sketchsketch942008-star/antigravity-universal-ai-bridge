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

function ensureAlarm() {
  chrome.alarms.get(ALARM_NAME, (existing) => {
    if (!existing) {
      chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "AG_FETCH_MEDIA_BASE64") return false;
  fetchUrlAsDataUrl(msg.url, msg.maxBytes || 15 * 1024 * 1024)
    .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
    .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
  return true;
});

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

chrome.runtime.onInstalled.addListener(() => { ensureAlarm(); connectWs(); });
chrome.runtime.onStartup.addListener(() => { ensureAlarm(); connectWs(); });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === ALARM_NAME) connectWs();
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
connectWs();
