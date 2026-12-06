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
  var KEEPALIVE_PORT = "ag-bridge-keepalive";
  var KEEPALIVE_PING_MS = 20000;
  var QUOTA_REFRESH_MS = 30000;
  var USER_MSG_SEL = 'user-query, .query-text, [data-message-author-role="user"], [data-testid="user-message"], .items-end, .user-message';

  var lastHref = window.location.href;
  var hud = null;
  var hudMounted = false;
  var chromeTabId = null;
  var keepalivePort = null;
  var keepaliveTimer = null;
  var quotaTimer = null;
  var sessionCalls = 0;
  var todayCalls = 0;
  var latestQuota = null;

  function persistTabId(id) {
    try { sessionStorage.setItem("__ag_bridge_tab_id__", String(id)); } catch (_) {}
  }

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

  function queryTarget(selector) {
    if (!selector) return null;
    if (PROVIDERS && typeof PROVIDERS.queryTarget === "function") {
      return PROVIDERS.queryTarget(selector, true);
    }
    return queryVisible(selector);
  }

  function isStopActive(selector) {
    var btn = queryTarget(selector);
    if (!btn || btn.disabled || btn.getAttribute("aria-disabled") === "true") return false;
    var st = window.getComputedStyle ? window.getComputedStyle(btn) : null;
    if (st && (st.display === "none" || st.visibility === "hidden" || st.opacity === "0")) return false;
    return true;
  }

  function getUserMessageCount() {
    try {
      return document.querySelectorAll(USER_MSG_SEL).length;
    } catch (_) {
      return 0;
    }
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

  function formatYyyyMmDd() {
    var d = new Date();
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }

  function dailyCallsKey(acct) {
    return "ag_calls:" + formatYyyyMmDd() + ":" + window.location.origin + ":" + (acct || "default");
  }

  function snapshotQuotaSync() {
    var raw = (PROVIDERS && typeof PROVIDERS.inspectAccountQuota === "function")
      ? PROVIDERS.inspectAccountQuota(provider)
      : {};
    var acct = (raw && raw.account) || (latestQuota && latestQuota.account) || "";
    var tier = (raw && raw.tier) || (latestQuota && latestQuota.tier) || "";
    return {
      account: acct,
      tier: tier,
      remainingText: (raw && raw.remainingText) || "",
      resetText: (raw && raw.resetText) || "",
      rateLimited: Boolean(raw && raw.rateLimited),
      rateLimitReason: (raw && raw.rateLimitReason) || "",
      todayCalls: todayCalls,
      sessionCalls: sessionCalls,
      updatedAt: (raw && raw.updatedAt) || Date.now()
    };
  }

  function refreshAccountQuota(pushStatus) {
    return new Promise(function (resolve) {
      var base = snapshotQuotaSync();
      var key = dailyCallsKey(base.account);
      function finalize(storedToday) {
        if (typeof storedToday === "number" && isFinite(storedToday)) {
          todayCalls = Math.max(0, storedToday);
        }
        base.todayCalls = todayCalls;
        base.sessionCalls = sessionCalls;
        latestQuota = base;
        if (hud && typeof hud.setAccountQuota === "function") {
          hud.setAccountQuota(latestQuota);
        }
        if (pushStatus && ws && ws.readyState === WebSocket.OPEN) {
          sendStatus(busy ? "working" : "idle");
        }
        resolve(latestQuota);
      }
      try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get([key], function (res) {
            finalize(Number(res && res[key]) || 0);
          });
          return;
        }
      } catch (_) {}
      finalize(todayCalls);
    });
  }

  function recordSuccessfulCall() {
    sessionCalls += 1;
    return new Promise(function (resolve) {
      var snap = snapshotQuotaSync();
      var key = dailyCallsKey(snap.account);
      try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          chrome.storage.local.get([key], function (res) {
            var nextCount = Math.max(0, Number(res && res[key]) || 0) + 1;
            todayCalls = nextCount;
            var data = {};
            data[key] = nextCount;
            chrome.storage.local.set(data, function () {
              refreshAccountQuota(false).then(resolve);
            });
          });
          return;
        }
      } catch (_) {}
      todayCalls += 1;
      refreshAccountQuota(false).then(resolve);
    });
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
    if (!latestQuota) latestQuota = snapshotQuotaSync();
    sendWs({
      type: "tab:register",
      tabId: tabId,
      chromeTabId: chromeTabId,
      kind: provider.kind,
      platform: provider.id,
      url: window.location.href,
      title: document.title || provider.name,
      chatKey: computeChatKey(),
      isEmptyChat: computeIsEmptyChat(),
      capabilities: provider.capabilities || {},
      accountQuota: latestQuota
    });
    refreshAccountQuota(true);
  }

  function sendStatus(statusText) {
    sendWs({
      type: "tab:status",
      tabId: tabId,
      chromeTabId: chromeTabId,
      kind: provider.kind,
      platform: provider.id,
      busy: busy,
      status: statusText || (busy ? "working" : "idle"),
      url: window.location.href,
      title: document.title || provider.name,
      chatKey: computeChatKey(),
      isEmptyChat: computeIsEmptyChat(),
      accountQuota: latestQuota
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

  function notifyBackgroundDedicated(isDed) {
    try {
      if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
        chrome.runtime.sendMessage(
          { type: "AG_SET_TAB_DEDICATED", dedicated: Boolean(isDed), bridgeTabId: tabId },
          function (res) {
            if (chrome.runtime && chrome.runtime.lastError) return;
            if (res && res.chromeTabId != null) chromeTabId = res.chromeTabId;
          }
        );
      }
    } catch (_) {}
  }

  function stopKeepalivePort() {
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    if (keepalivePort) {
      var p = keepalivePort;
      keepalivePort = null;
      try { p.disconnect(); } catch (_) {}
    }
  }

  function startKeepalivePort() {
    if (!dedicated || keepalivePort) return;
    if (typeof chrome === "undefined" || !chrome.runtime || typeof chrome.runtime.connect !== "function") return;
    try {
      var port = chrome.runtime.connect({ name: KEEPALIVE_PORT });
      keepalivePort = port;
      port.onMessage.addListener(function (m) {
        if (m && m.type === "pong" && dedicated && (!ws || ws.readyState === WebSocket.CLOSED)) {
          connectWs();
        }
      });
      port.onDisconnect.addListener(function () {
        if (keepalivePort === port) keepalivePort = null;
        if (keepaliveTimer) {
          clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
        if (dedicated) {
          setTimeout(function () {
            if (dedicated) startKeepalivePort();
          }, 2000);
        }
      });
      if (keepaliveTimer) clearInterval(keepaliveTimer);
      keepaliveTimer = setInterval(function () {
        if (!dedicated || !keepalivePort) return;
        try { keepalivePort.postMessage({ type: "ping", tabId: tabId, ts: Date.now() }); } catch (_) {}
      }, KEEPALIVE_PING_MS);
      try { port.postMessage({ type: "ping", tabId: tabId, ts: Date.now() }); } catch (_) {}
    } catch (_) {}
  }

  function stopQuotaTimer() {
    if (quotaTimer) {
      clearInterval(quotaTimer);
      quotaTimer = null;
    }
  }

  function startQuotaTimer() {
    if (quotaTimer) return;
    quotaTimer = setInterval(function () {
      if (dedicated) refreshAccountQuota(true);
    }, QUOTA_REFRESH_MS);
  }

  function setDedicated(next) {
    dedicated = Boolean(next);
    notifyBackgroundDedicated(dedicated);
    if (dedicated) {
      startKeepalivePort();
      startQuotaTimer();
      refreshAccountQuota(false);
      connectWs();
    } else {
      stopKeepalivePort();
      stopQuotaTimer();
      disconnectWs();
    }
  }

  function getComposerText(el) {
    if (!el) return "";
    var tag = (el.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "INPUT") return String(el.value || "");
    return String(el.innerText || el.textContent || "");
  }

  function hasInsertedContent(el, text) {
    var cur = String(el.innerText || el.textContent || "").trim();
    var minLen = Math.min(text.length, 16);
    if (cur.length < minLen) return false;
    var probe = String(text || "").replace(/\s+/g, " ").trim().slice(0, 20);
    return !probe || cur.replace(/\s+/g, " ").indexOf(probe) !== -1;
  }

  function setComposerValue(el, text) {
    try { el.focus(); } catch (_) {}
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
      document.execCommand("insertText", false, text);
    } catch (_) {}
    if (hasInsertedContent(el, text)) return;

    try {
      var dt = new DataTransfer();
      dt.setData("text/plain", text);
      el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
    } catch (_) {}
    if (hasInsertedContent(el, text)) return;

    try {
      el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: text }));
    } catch (_) {}
    el.textContent = text;
    try {
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    } catch (_) {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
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
          try { composer.focus(); } catch (_) {}
          composer.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
        },
        function () {
          try { composer.focus(); } catch (_) {}
          composer.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
        }
      ];
      for (var i = 0; i < attempts.length; i++) {
        try { attempts[i](); } catch (_) { continue; }
        for (var p = 0; p < 12; p++) {
          await sleep(250);
          var bodyTxt = (document.body ? (document.body.innerText || "") + "\n" + (document.body.textContent || "") : "");
          if (bodyTxt.indexOf(token) !== -1) return fileName;
        }
      }
    } catch (_) {}
    return null;
  }

  function waitStage(obsState, checkFn, maxWaitMs, pollMs) {
    return new Promise(function (resolve) {
      var done = false;
      var deadline = Date.now() + maxWaitMs;
      var timer = null;
      function finish(val) {
        if (done) return;
        done = true;
        if (timer) { clearInterval(timer); timer = null; }
        obsState.onMutate = null;
        resolve(val);
      }
      function evaluate() {
        if (done) return;
        try {
          var hit = checkFn();
          if (hit) { finish(hit); return; }
        } catch (_) {}
        if (Date.now() >= deadline) finish(null);
      }
      obsState.onMutate = evaluate;
      evaluate();
      if (!done) timer = setInterval(evaluate, pollMs);
    });
  }

  async function askWebProvider(msg) {
    var promptText = String(msg.prompt || msg.text || "");
    if (!promptText) throw new Error("Empty prompt received.");
    var deliveryConfirmMs = Math.max(3000, Number(msg.deliveryConfirmMs) || 20000);
    var firstTokenMs = Math.max(5000, Number(msg.firstTokenMs) || 60000);
    var timeoutMs = Math.max(15000, Number(msg.timeoutMs) || 900000);
    var startAt = Date.now();

    var sel = provider.selectors || {};
    var composer = queryTarget(sel.composer);
    if (!composer) throw new Error("Composer not found for " + provider.name);

    var beforeUserCount = getUserMessageCount();
    var beforeNodes = getResponseNodes();
    var prevCount = beforeNodes.length;
    var prevLastText = prevCount ? PROVIDERS.extractCleanResponse(beforeNodes[prevCount - 1]) : "";

    var uploadedName = null;
    if (promptText.length > LARGE_PROMPT_CHARS) {
      uploadedName = await attachLargePromptFile(composer, promptText);
    }
    var insertedText = uploadedName
      ? ("Read the attached file (" + uploadedName + ") carefully and execute the CURRENT TASK TO EXECUTE section inside it.")
      : promptText;
    composer = queryTarget(sel.composer) || composer;
    setComposerValue(composer, insertedText);
    var insertedLen = Math.max(1, insertedText.trim().length);
    var fp = String(msg.promptFingerprint || "").trim() || insertedText.replace(/\s+/g, " ").trim().slice(0, 96);

    var sent = false;
    var waitUntil = Date.now() + (uploadedName ? 20000 : 5000);
    while (Date.now() < waitUntil) {
      var btn = queryTarget(sel.sendBtn);
      if (btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
        btn.click();
        sent = true;
        break;
      }
      await sleep(200);
    }
    if (!sent) {
      var curComp = (composer && composer.isConnected) ? composer : queryTarget(sel.composer);
      var hasComposerText = getComposerText(curComp).trim().length > 0;
      if (hasComposerText && !isStopActive(sel.stopBtn)) {
        (curComp || composer).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
      }
    }

    var obsState = { onMutate: null };
    var observer = null;
    var targetEl = null;

    function detectChangedResponse() {
      var nodes = getResponseNodes();
      if (nodes.length > prevCount) return nodes[nodes.length - 1];
      if (nodes.length > 0) {
        var cand = nodes[nodes.length - 1];
        if (PROVIDERS.extractCleanResponse(cand) !== prevLastText) return cand;
      }
      return null;
    }

    if (typeof MutationObserver !== "undefined" && (document.body || document.documentElement)) {
      observer = new MutationObserver(function () {
        if (typeof obsState.onMutate === "function") obsState.onMutate();
      });
      observer.observe(document.body || document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true
      });
    }

    try {
      var delivered = await waitStage(obsState, function () {
        var activeComp = (composer && composer.isConnected) ? composer : queryTarget(sel.composer);
        var compLen = getComposerText(activeComp).trim().length;
        if (compLen === 0 || compLen < insertedLen * 0.2) return true;
        if (isStopActive(sel.stopBtn)) return true;
        if (detectChangedResponse()) return true;
        if (getUserMessageCount() > beforeUserCount) return true;
        if (fp && typeof PROVIDERS.hasPromptFingerprint === "function" && PROVIDERS.hasPromptFingerprint(provider, fp)) return true;
        if (uploadedName && typeof PROVIDERS.hasPromptFingerprint === "function" && PROVIDERS.hasPromptFingerprint(provider, uploadedName)) return true;
        return false;
      }, deliveryConfirmMs, 250);

      if (!delivered) {
        var delivErr = new Error("Prompt delivery not confirmed within " + deliveryConfirmMs + "ms");
        delivErr.code = "DELIVERY_TIMEOUT";
        throw delivErr;
      }

      var gotFirstToken = await waitStage(obsState, function () {
        if (isStopActive(sel.stopBtn)) return true;
        var changed = detectChangedResponse();
        if (changed) { targetEl = changed; return true; }
        return false;
      }, firstTokenMs, 400);

      if (!gotFirstToken) {
        var ftErr = new Error("First token not received within " + firstTokenMs + "ms from " + provider.name);
        ftErr.code = "FIRST_TOKEN_TIMEOUT";
        throw ftErr;
      }

      var deadline = startAt + timeoutMs;
      var stableTicks = 0;
      var lastText = "";
      var lastTickAt = 0;

      await new Promise(function (resolve) {
        var finished = false;
        var pollTimer = null;
        function doneCompletion() {
          if (finished) return;
          finished = true;
          if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
          obsState.onMutate = null;
          resolve();
        }
        function sample(fromObserver) {
          if (finished) return;
          var now = Date.now();
          if (now >= deadline) { doneCompletion(); return; }
          var changed = detectChangedResponse();
          if (changed) targetEl = changed;
          var streaming = isStopActive(sel.stopBtn);
          var curText = targetEl ? PROVIDERS.extractCleanResponse(targetEl) : "";
          if (streaming || !curText || curText !== lastText) {
            stableTicks = 0;
            lastText = curText;
            lastTickAt = now;
            return;
          }
          if (fromObserver && now - lastTickAt < 450) return;
          lastTickAt = now;
          stableTicks += 1;
          if (stableTicks >= 3) doneCompletion();
        }
        obsState.onMutate = function () { sample(true); };
        pollTimer = setInterval(function () { sample(false); }, 600);
        sample(false);
      });
    } finally {
      if (observer) {
        try { observer.disconnect(); } catch (_) {}
      }
    }

    if (!targetEl) targetEl = detectChangedResponse();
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
      await refreshAccountQuota(false);
      var csNodes = getResponseNodes();
      var csSel = provider.selectors || {};
      var csStop = queryTarget(csSel.stopBtn);
      var csStreaming = Boolean(csStop && !csStop.disabled && isStopActive(csSel.stopBtn));
      var hasPrompt = Boolean(
        msg.promptFingerprint &&
        PROVIDERS.hasPromptFingerprint &&
        PROVIDERS.hasPromptFingerprint(provider, msg.promptFingerprint)
      );
      var csRes = {
        type: "tab:result",
        id: msg.id,
        tabId: tabId,
        ok: true,
        isEmptyChat: csNodes.length === 0,
        chatKey: computeChatKey(),
        title: document.title || "",
        url: window.location.href,
        hasPrompt: hasPrompt,
        streaming: csStreaming,
        accountQuota: latestQuota,
        chromeTabId: chromeTabId
      };
      if (hasPrompt && !csStreaming && csNodes.length > 0) {
        csRes.lastReply = PROVIDERS.extractCleanResponse(csNodes[csNodes.length - 1]);
      }
      sendWs(csRes);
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
        await recordSuccessfulCall();
        sendWs({
          type: "tab:result", id: msg.id, tabId: tabId, ok: true,
          reply: out.reply, media: out.media,
          chatKey: computeChatKey(), isEmptyChat: computeIsEmptyChat(),
          accountQuota: latestQuota, chromeTabId: chromeTabId
        });
      } catch (e) {
        await refreshAccountQuota(false);
        sendWs({
          type: "tab:result",
          id: msg.id,
          tabId: tabId,
          ok: false,
          error: String(e && e.message || e),
          errorCode: (e && e.code) || "",
          rateLimited: Boolean(latestQuota && latestQuota.rateLimited),
          accountQuota: latestQuota,
          chromeTabId: chromeTabId
        });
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
        accountQuota: latestQuota,
        onToggleDedicate: function (next) { setDedicated(next); },
        onRefreshQuota: function () {
          refreshAccountQuota(true).then(function (q) {
            if (hud) {
              hud.showToast(
                q && q.rateLimited ? ("Rate limit active: " + (q.rateLimitReason || "check tab")) : "Account & quota refreshed.",
                q && q.rateLimited ? "warn" : "info"
              );
            }
          });
        },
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
      if (latestQuota && typeof hud.setAccountQuota === "function") {
        hud.setAccountQuota(latestQuota);
      }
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
      refreshAccountQuota(false);
      if (ws && ws.readyState === WebSocket.OPEN) {
        if (changedProvider) sendRegister();
        else sendStatus(busy ? "working" : "idle");
      } else if (autoConnect && !dedicated) {
        setDedicated(true);
      }
    } else if (hudMounted) {
      setDedicated(false);
      hud.unmount();
      hudMounted = false;
    }
  }

  function queryInitialTabState(cb) {
    var settled = false;
    function done(res) {
      if (settled) return;
      settled = true;
      cb(res || null);
    }
    var timer = setTimeout(function () { done(null); }, 800);
    try {
      if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.sendMessage === "function") {
        chrome.runtime.sendMessage({ type: "AG_GET_TAB_STATE" }, function (res) {
          clearTimeout(timer);
          if (chrome.runtime && chrome.runtime.lastError) { done(null); return; }
          done(res || null);
        });
        return;
      }
    } catch (_) {}
    clearTimeout(timer);
    done(null);
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
      if (!msg || !msg.type) return;
      if (msg.type === "AG_MOUNT_COLLECTOR") {
        forcedCollector = true;
        ensureHud();
        if (hud) hud.showToast("Collector HUD mounted.", "info");
        if (typeof sendResponse === "function") sendResponse({ ok: true, tabId: tabId });
        return;
      }
      if (msg.type === "AG_KEEPALIVE_WAKE") {
        if (dedicated) {
          startKeepalivePort();
          connectWs();
          refreshAccountQuota(true);
        }
        if (typeof sendResponse === "function") sendResponse({ ok: true, tabId: tabId, dedicated: dedicated });
      }
    });
  }

  window.addEventListener("popstate", function () { syncMountAndRoute(true); });
  window.addEventListener("hashchange", function () { syncMountAndRoute(true); });
  setInterval(function () { syncMountAndRoute(false); }, ROUTE_POLL_MS);

  queryInitialTabState(function (tabState) {
    if (tabState && tabState.chromeTabId != null) {
      chromeTabId = tabState.chromeTabId;
    }
    if (tabState && tabState.bridgeTabId) {
      tabId = String(tabState.bridgeTabId);
      persistTabId(tabId);
      if (hud) hud.updatePoolSnapshot({ tabId: tabId });
    }
    var wasDedicated = Boolean(tabState && tabState.dedicated);
    if (wasDedicated && !provider.shouldAutoMount) {
      forcedCollector = true;
    }
    loadAutoConnect(function (enabled) {
      autoConnect = enabled;
      syncMountAndRoute(true);
      if (hudMounted && hud) hud.setAutoConnect(autoConnect);
      refreshAccountQuota(false);
      setTimeout(function () { refreshAccountQuota(dedicated); }, 2500);
      if (wasDedicated || (autoConnect && (provider.shouldAutoMount || forcedCollector))) {
        setDedicated(true);
      }
    });
  });
})();
