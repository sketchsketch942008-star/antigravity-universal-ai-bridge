(function () {
  "use strict";

  if (window.__AG_BRIDGE_V3_LOADED__) return;
  window.__AG_BRIDGE_V3_LOADED__ = true;

  var PROVIDERS = window.__AG_BRIDGE_PROVIDERS__;
  var HUD_MOD = window.__AG_BRIDGE_HUD__;
  if (!PROVIDERS || !HUD_MOD) return;

  var HUB_URL = "ws://127.0.0.1:4545";
  var LARGE_PROMPT_CHARS = 20000;
  var RECONNECT_MS = 3000;
  var ROUTE_POLL_MS = 1500;

  var tabId = getOrCreateTabId();
  var provider = PROVIDERS.detectProvider(window.location);
  var forcedCollector = false;
  var autoConnect = false;
  var dedicated = false;
  var busy = false;
  var ws = null;
  var reconnectTimer = null;
  var lastHref = window.location.href;
  var hud = null;
  var hudMounted = false;

  function getOrCreateTabId() {
    var key = "__ag_bridge_tab_id__";
    try {
      var existing = sessionStorage.getItem(key);
      if (existing) return existing;
      var suffix = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
        ? crypto.randomUUID().slice(0, 8)
        : Math.random().toString(36).slice(2, 10);
      var id = "tab-" + suffix;
      sessionStorage.setItem(key, id);
      return id;
    } catch (_) {
      return "tab-" + Math.random().toString(36).slice(2, 10);
    }
  }

  function autoConnectKey() {
    return "ag_auto_connect:" + window.location.origin;
  }

  function loadAutoConnect(cb) {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        var key = autoConnectKey();
        chrome.storage.local.get([key], function (res) {
          cb(Boolean(res && res[key]));
        });
        return;
      }
    } catch (_) {}
    cb(false);
  }

  function saveAutoConnect(val) {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        var obj = {};
        obj[autoConnectKey()] = Boolean(val);
        chrome.storage.local.set(obj);
      }
    } catch (_) {}
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    var st = window.getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function queryVisible(selector) {
    if (!selector) return null;
    var nodes = document.querySelectorAll(selector);
    for (var i = 0; i < nodes.length; i++) {
      if (isVisible(nodes[i])) return nodes[i];
    }
    return nodes[0] || null;
  }

  function getResponseNodes() {
    if (PROVIDERS && typeof PROVIDERS.getResponseElements === "function") {
      return PROVIDERS.getResponseElements(provider);
    }
    var sel = provider && provider.selectors && provider.selectors.response;
    return sel ? Array.prototype.slice.call(document.querySelectorAll(sel)) : [];
  }

  function computeChatKey() {
    return window.location.origin + window.location.pathname;
  }

  function computeIsEmptyChat() {
    return getResponseNodes().length === 0;
  }

  function sendWs(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  function sendRegister() {
    sendWs({
      type: "tab:register",
      tabId: tabId,
      kind: provider.kind,
      platform: provider.id,
      url: window.location.href,
      title: document.title || provider.name,
      chatKey: computeChatKey(),
      isEmptyChat: computeIsEmptyChat(),
      capabilities: provider.capabilities || {}
    });
  }

  function sendStatus(statusText) {
    sendWs({
      type: "tab:status",
      tabId: tabId,
      kind: provider.kind,
      platform: provider.id,
      busy: busy,
      status: statusText || (busy ? "working" : "idle"),
      url: window.location.href,
      title: document.title || provider.name,
      chatKey: computeChatKey(),
      isEmptyChat: computeIsEmptyChat()
    });
  }

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function disconnectWs() {
    clearReconnect();
    if (ws) {
      var old = ws;
      ws = null;
      try { old.onclose = null; old.onerror = null; old.onmessage = null; old.close(); } catch (_) {}
    }
    if (hud) hud.setState("standby", "Disconnected");
  }

  function connectWs() {
    if (!dedicated) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    clearReconnect();
    if (hud) hud.setState("connecting", "Connecting to Hub");

    try {
      ws = new WebSocket(HUB_URL);
    } catch (_) {
      scheduleReconnect();
      return;
    }

    ws.onopen = function () {
      clearReconnect();
      if (hud) hud.setState(busy ? "working" : "connected", "Connected to Hub");
      sendRegister();
    };

    ws.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      handleHubMessage(msg);
    };

    ws.onerror = function () {
      if (ws && ws.readyState !== WebSocket.CLOSED) {
        try { ws.close(); } catch (_) {}
      }
    };

    ws.onclose = function () {
      ws = null;
      if (dedicated) {
        if (hud) hud.setState("connecting", "Reconnecting...");
        scheduleReconnect();
      } else if (hud) {
        hud.setState("standby", "Standby");
      }
    };
  }

  function scheduleReconnect() {
    clearReconnect();
    if (!dedicated) return;
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      if (dedicated) connectWs();
    }, RECONNECT_MS);
  }

  function setDedicated(next) {
    dedicated = Boolean(next);
    if (dedicated) connectWs();
    else disconnectWs();
  }

  function setComposerValue(el, text) {
    el.focus();
    var tag = (el.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "INPUT") {
      var proto = tag === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, text);
      else el.value = text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    try {
      var sel = window.getSelection();
      var range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      if (document.execCommand("insertText", false, text)) return;
    } catch (_) {}
    el.textContent = text;
    try {
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    } catch (_) {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  async function attachLargePromptFile(composer, text) {
    var token = "context_" + Math.random().toString(36).slice(2, 6);
    var fileName = token + ".txt";
    try {
      var dt = new DataTransfer();
      dt.items.add(new File([text], fileName, { type: "text/plain" }));
      var attempts = [
        function () {
          var fileInput = document.querySelector('input[type="file"]');
          if (!fileInput) return;
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        },
        function () {
          composer.focus();
          composer.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
        },
        function () {
          composer.focus();
          composer.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
        }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try { attempts[i](); } catch (_) { continue; }
        for (var p = 0; p < 12; p++) {
          await sleep(250);
          if ((document.body.innerText || "").indexOf(token) !== -1) return fileName;
        }
      }
    } catch (_) {}
    return null;
  }

  async function askWebProvider(msg) {
    var promptText = String(msg.prompt || msg.text || "");
    if (!promptText) throw new Error("Empty prompt received.");
    var sel = provider.selectors || {};
    var composer = queryVisible(sel.composer);
    if (!composer) throw new Error("Composer not found for " + provider.name);

    var beforeNodes = getResponseNodes();
    var prevCount = beforeNodes.length;
    var prevLastText = prevCount ? PROVIDERS.extractCleanResponse(beforeNodes[prevCount - 1]) : "";

    var uploadedName = null;
    if (promptText.length > LARGE_PROMPT_CHARS) {
      uploadedName = await attachLargePromptFile(composer, promptText);
    }
    if (uploadedName) {
      setComposerValue(composer, "Read the attached file (" + uploadedName + ") carefully and execute the CURRENT TASK TO EXECUTE section inside it.");
    } else {
      setComposerValue(composer, promptText);
    }

    var sent = false;
    var waitUntil = Date.now() + (uploadedName ? 20000 : 5000);
    while (Date.now() < waitUntil) {
      var btn = queryVisible(sel.sendBtn);
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        btn.click();
        sent = true;
        break;
      }
      await sleep(200);
    }
    if (!sent) {
      var hasComposerText = String((composer.value !== undefined ? composer.value : composer.textContent) || "").trim().length > 0;
      if (hasComposerText && !queryVisible(sel.stopBtn)) {
        composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      }
    }

    var timeoutMs = Math.max(15000, Number(msg.timeoutMs) || 900000);
    var deadline = Date.now() + timeoutMs;
    var stableTicks = 0;
    var lastText = "";
    var targetEl = null;

    await sleep(600);
    while (Date.now() < deadline) {
      var nodes = getResponseNodes();
      var stopBtn = queryVisible(sel.stopBtn);
      var streaming = Boolean(stopBtn && !stopBtn.disabled);
      if (nodes.length > prevCount) {
        targetEl = nodes[nodes.length - 1];
      } else if (nodes.length > 0) {
        var cand = nodes[nodes.length - 1];
        if (PROVIDERS.extractCleanResponse(cand) !== prevLastText) targetEl = cand;
      }
      var curText = targetEl ? PROVIDERS.extractCleanResponse(targetEl) : "";
      if (!streaming && curText && curText === lastText) {
        stableTicks += 1;
        if (stableTicks >= 4) break;
      } else {
        stableTicks = 0;
        lastText = curText;
      }
      await sleep(750);
    }

    if (!targetEl) throw new Error("Timed out waiting for response from " + provider.name);
    if (msg.extractMedia && typeof PROVIDERS.waitForMediaReady === "function") {
      await PROVIDERS.waitForMediaReady(targetEl, 8000);
    }
    var media = PROVIDERS.extractRichMedia(targetEl);
    if (msg.extractMedia && media.length && typeof PROVIDERS.hydrateMediaItems === "function") {
      media = await PROVIDERS.hydrateMediaItems(media, targetEl, { maxImages: 4 });
    }
    return {
      reply: PROVIDERS.extractCleanResponse(targetEl),
      media: media
    };
  }

  async function handleHubMessage(msg) {
    if (!msg || !msg.type || msg.type === "replaced") return;

    if (msg.type === "pool:snapshot") {
      if (hud) hud.updatePoolSnapshot(Object.assign({}, msg, { tabId: tabId }));
      return;
    }
    if (msg.type === "schedule:error") {
      if (hud) hud.showToast(msg.error || "Schedule error", "error");
      return;
    }
    if (msg.type === "check_session") {
      sendWs({
        type: "tab:result", id: msg.id, tabId: tabId, ok: true,
        isEmptyChat: computeIsEmptyChat(), chatKey: computeChatKey(),
        title: document.title || "", url: window.location.href
      });
      return;
    }
    if (msg.type === "collect_dom") {
      try {
        var snapshot = PROVIDERS.collectPageDom(msg);
        if (snapshot && Array.isArray(snapshot.media) && snapshot.media.length && typeof PROVIDERS.hydrateMediaItems === "function") {
          snapshot.media = await PROVIDERS.hydrateMediaItems(snapshot.media, document, { maxImages: 4 });
        }
        sendWs({ type: "tab:result", id: msg.id, tabId: tabId, ok: true, snapshot: snapshot });
      } catch (e) {
        sendWs({ type: "tab:result", id: msg.id, tabId: tabId, ok: false, error: e.message });
      }
      return;
    }
    if (msg.type === "workspace_action") {
      try {
        var res = PROVIDERS.runWorkspaceAction(provider.id, msg);
        sendWs({ type: "tab:result", id: msg.id, tabId: tabId, ok: true, workspaceData: res });
      } catch (e) {
        sendWs({ type: "tab:result", id: msg.id, tabId: tabId, ok: false, error: e.message });
      }
      return;
    }
    if (msg.type === "prompt") {
      busy = true;
      if (hud) hud.setState("working", "Running prompt");
      sendStatus("working");
      try {
        var out = await askWebProvider(msg);
        sendWs({
          type: "tab:result", id: msg.id, tabId: tabId, ok: true,
          reply: out.reply, media: out.media,
          chatKey: computeChatKey(), isEmptyChat: computeIsEmptyChat()
        });
      } catch (e) {
        sendWs({ type: "tab:result", id: msg.id, tabId: tabId, ok: false, error: String(e && e.message || e) });
      } finally {
        busy = false;
        if (hud) hud.setState(ws && ws.readyState === WebSocket.OPEN ? "connected" : "standby");
        sendStatus("idle");
      }
    }
  }

  function requireWsOrToast() {
    if (ws && ws.readyState === WebSocket.OPEN) return true;
    if (hud) hud.showToast("Connect this tab to Hub first.", "warn");
    return false;
  }

  function ensureHud() {
    if (!hud) {
      hud = HUD_MOD.createBridgeHUD({
        provider: provider,
        tabId: tabId,
        onToggleDedicate: function (next) { setDedicated(next); },
        onCaptureSnapshot: function () {
          var snap = PROVIDERS.collectPageDom({});
          if (hud) hud.showToast("Snapshot captured (" + snap.content.length + " chars)", "success");
        },
        onToggleAutoConnect: function (next) {
          autoConnect = Boolean(next);
          saveAutoConnect(autoConnect);
          if (autoConnect && !dedicated) setDedicated(true);
        },
        onScheduleUpsert: function (schedule) {
          if (requireWsOrToast()) sendWs({ type: "schedule:upsert", schedule: schedule });
        },
        onScheduleDelete: function (id) {
          if (requireWsOrToast()) sendWs({ type: "schedule:delete", id: id });
        },
        onScheduleTrigger: function (id) {
          if (requireWsOrToast()) sendWs({ type: "schedule:trigger", id: id });
        }
      });
    }
    if (!hudMounted) {
      hud.mount();
      hudMounted = true;
      hud.setProvider(provider);
      hud.setAutoConnect(autoConnect);
    }
  }

  function syncMountAndRoute(forceCheck) {
    var href = window.location.href;
    if (!forceCheck && href === lastHref) return;
    lastHref = href;
    var nextProvider = PROVIDERS.detectProvider(window.location);
    var changedProvider = nextProvider.id !== provider.id || nextProvider.kind !== provider.kind;
    provider = nextProvider;

    if (provider.shouldAutoMount || forcedCollector) {
      ensureHud();
      hud.setProvider(provider);
      if (ws && ws.readyState === WebSocket.OPEN) {
        if (changedProvider) sendRegister();
        else sendStatus(busy ? "working" : "idle");
      } else if (autoConnect && !dedicated) {
        setDedicated(true);
      }
    } else if (hudMounted) {
      dedicated = false;
      disconnectWs();
      hud.unmount();
      hudMounted = false;
    }
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
      if (msg && msg.type === "AG_MOUNT_COLLECTOR") {
        forcedCollector = true;
        ensureHud();
        if (hud) hud.showToast("Collector HUD mounted.", "info");
        if (typeof sendResponse === "function") sendResponse({ ok: true, tabId: tabId });
      }
    });
  }

  window.addEventListener("popstate", function () { syncMountAndRoute(true); });
  window.addEventListener("hashchange", function () { syncMountAndRoute(true); });
  setInterval(function () { syncMountAndRoute(false); }, ROUTE_POLL_MS);

  loadAutoConnect(function (enabled) {
    autoConnect = enabled;
    syncMountAndRoute(true);
    if (hudMounted && hud) hud.setAutoConnect(autoConnect);
    if (autoConnect && (provider.shouldAutoMount || forcedCollector)) {
      setDedicated(true);
    }
  });
})();
