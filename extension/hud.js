(function (global) {
  "use strict";

  var HOST_ID = "ag-bridge-v3-host";
  var SVG_NS = "http://www.w3.org/2000/svg";

  var ICON_GRIP = '<svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">' +
    '<circle cx="2.5" cy="2.5" r="1.2"/><circle cx="7.5" cy="2.5" r="1.2"/>' +
    '<circle cx="2.5" cy="7" r="1.2"/><circle cx="7.5" cy="7" r="1.2"/>' +
    '<circle cx="2.5" cy="11.5" r="1.2"/><circle cx="7.5" cy="11.5" r="1.2"/></svg>';

  var ICON_CHEVRON = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 4.5L6 7.5L9 4.5"/></svg>';

  var ICON_TRASH = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2 3.2h8M4.5 3.2V2.2h3v1M3.2 3.2l.5 6.8h4.6l.5-6.8"/></svg>';

  var ICON_PLAY = '<svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">' +
    '<path d="M2.5 1.8L8.2 5L2.5 8.2Z"/></svg>';

  var CSS = [
    ":host{all:initial;position:fixed;z-index:2147483647;font-family:Inter,system-ui,-apple-system,sans-serif;color:#e6edf3;font-size:12px;line-height:1.4;-webkit-font-smoothing:antialiased;}",
    "*{box-sizing:border-box;}",
    ".wrap{position:fixed;top:12px;left:0;display:flex;flex-direction:column;align-items:flex-end;gap:6px;user-select:none;}",
    ".surface{background:rgba(13,16,23,0.88);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);border:1px solid rgba(255,255,255,0.12);box-shadow:0 8px 28px rgba(0,0,0,0.45);}",
    ".pill{display:flex;align-items:center;gap:8px;height:36px;padding:0 10px 0 8px;border-radius:999px;white-space:nowrap;}",
    ".grip{display:flex;align-items:center;justify-content:center;color:#7d8590;cursor:grab;padding:4px 2px;touch-action:none;}",
    ".grip:active{cursor:grabbing;color:#e6edf3;}",
    ".status{display:inline-flex;align-items:center;gap:5px;}",
    ".ring{width:14px;height:14px;display:block;}",
    ".ring.spin{animation:ag-spin 1s linear infinite;}",
    ".ring.pulse{animation:ag-pulse 1.4s ease-in-out infinite;}",
    "@keyframes ag-spin{to{transform:rotate(360deg);}}",
    "@keyframes ag-pulse{0%,100%{opacity:1;}50%{opacity:0.35;}}",
    ".timer{font-variant-numeric:tabular-nums;font-size:11px;font-weight:600;color:#58a6ff;display:none;}",
    ".timer.show{display:inline;}",
    ".badge{padding:2px 7px;border-radius:999px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.08);font-weight:600;font-size:11px;color:#e6edf3;max-width:110px;overflow:hidden;text-overflow:ellipsis;}",
    ".quota-chip{display:none;padding:2px 7px;border-radius:999px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.1);font-size:10.5px;font-weight:600;color:#c9d1d9;font-variant-numeric:tabular-nums;max-width:132px;overflow:hidden;text-overflow:ellipsis;}",
    ".quota-chip.ok{background:rgba(63,185,80,0.14);border-color:rgba(63,185,80,0.38);color:#3fb950;}",
    ".quota-chip.warn{background:rgba(248,81,73,0.16);border-color:rgba(248,81,73,0.42);color:#ff7b72;}",
    ".pool-stat{font-size:11px;color:#8b949e;font-variant-numeric:tabular-nums;}",
    ".sep{width:1px;height:14px;background:rgba(255,255,255,0.1);}",
    ".sw{position:relative;width:28px;height:16px;border-radius:999px;background:rgba(255,255,255,0.14);border:1px solid rgba(255,255,255,0.12);cursor:pointer;padding:0;transition:background .15s;}",
    ".sw::after{content:'';position:absolute;top:1px;left:1px;width:12px;height:12px;border-radius:50%;background:#c9d1d9;transition:transform .15s,background .15s;}",
    ".sw[aria-checked='true']{background:rgba(63,185,80,0.35);border-color:rgba(63,185,80,0.55);}",
    ".sw[aria-checked='true']::after{transform:translateX(12px);background:#3fb950;}",
    ".icon-btn{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:6px;border:1px solid transparent;background:transparent;color:#8b949e;cursor:pointer;padding:0;transition:background .15s,color .15s;}",
    ".icon-btn:hover{background:rgba(255,255,255,0.08);color:#e6edf3;}",
    ".chev svg{transition:transform .18s;}",
    ".chev.open svg{transform:rotate(180deg);}",
    ".drawer{width:320px;max-height:460px;overflow-y:auto;border-radius:12px;padding:12px;display:none;flex-direction:column;gap:12px;user-select:text;}",
    ".drawer.open{display:flex;}",
    ".sec{display:flex;flex-direction:column;gap:6px;}",
    ".sec-hdr{display:flex;align-items:center;justify-content:space-between;font-size:11px;font-weight:600;letter-spacing:0.03em;text-transform:uppercase;color:#8b949e;}",
    ".meta-tag{font-size:10px;font-weight:600;padding:1px 6px;border-radius:999px;background:rgba(255,255,255,0.07);color:#c9d1d9;text-transform:none;letter-spacing:0;}",
    ".list{display:flex;flex-direction:column;gap:4px;}",
    ".row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);}",
    ".row.current{border-color:rgba(88,166,255,0.4);background:rgba(88,166,255,0.07);}",
    ".row-main{min-width:0;flex:1;display:flex;flex-direction:column;gap:1px;}",
    ".row-title{font-size:12px;font-weight:500;color:#e6edf3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}",
    ".row-sub{font-size:10px;color:#8b949e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}",
    ".tag{font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;flex-shrink:0;}",
    ".tag.idle{background:rgba(63,185,80,0.16);color:#3fb950;}",
    ".tag.busy{background:rgba(88,166,255,0.18);color:#58a6ff;}",
    ".tag.warn{background:rgba(210,153,34,0.18);color:#e3b341;}",
    ".tag.limit{background:rgba(248,81,73,0.18);color:#ff7b72;}",
    ".quota-card{display:flex;flex-direction:column;gap:5px;padding:7px 9px;border-radius:8px;background:rgba(255,255,255,0.035);border:1px solid rgba(255,255,255,0.07);}",
    ".q-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;}",
    ".q-acct-wrap{display:flex;align-items:center;gap:6px;min-width:0;flex:1;}",
    ".q-acct{font-size:12px;font-weight:500;color:#e6edf3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}",
    ".q-sub{font-size:10.5px;color:#8b949e;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}",
    ".q-note{font-size:10px;color:#8b949e;padding-top:4px;border-top:1px solid rgba(255,255,255,0.06);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}",
    ".q-note.warn{color:#e3b341;}",
    ".actions-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:8px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);}",
    ".btn{font-family:inherit;font-size:11px;font-weight:500;padding:5px 9px;border-radius:6px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.06);color:#e6edf3;cursor:pointer;transition:background .15s;}",
    ".btn:hover{background:rgba(255,255,255,0.12);}",
    ".btn.primary{background:rgba(88,166,255,0.2);border-color:rgba(88,166,255,0.45);color:#79c0ff;}",
    ".btn.primary:hover{background:rgba(88,166,255,0.3);}",
    ".btn.sm{padding:2px 7px;font-size:10px;}",
    ".auto-wrap{display:flex;align-items:center;gap:6px;font-size:11px;color:#c9d1d9;}",
    ".form{display:none;flex-direction:column;gap:6px;padding:8px;border-radius:8px;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.09);}",
    ".form.open{display:flex;}",
    ".form-row{display:flex;gap:6px;}",
    ".inp{width:100%;font-family:inherit;font-size:11px;color:#e6edf3;background:rgba(0,0,0,0.35);border:1px solid rgba(255,255,255,0.14);border-radius:6px;padding:5px 7px;outline:none;}",
    ".inp:focus{border-color:rgba(88,166,255,0.6);}",
    "textarea.inp{resize:vertical;min-height:48px;}",
    ".row-acts{display:flex;align-items:center;gap:3px;flex-shrink:0;}",
    ".empty{font-size:11px;color:#7d8590;padding:4px 2px;}",
    ".toast{position:fixed;bottom:16px;right:16px;padding:7px 12px;border-radius:8px;font-size:12px;font-weight:500;color:#e6edf3;opacity:0;pointer-events:none;transition:opacity .18s;max-width:300px;}",
    ".toast.show{opacity:1;}",
    ".toast.success{border-color:rgba(63,185,80,0.5);}",
    ".toast.warn{border-color:rgba(210,153,34,0.5);}",
    ".toast.error{border-color:rgba(248,81,73,0.55);}"
  ].join("");

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function fmtElapsed(sec) {
    var s = Math.max(0, Math.floor(sec));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return (m < 10 ? "0" : "") + m + ":" + (r < 10 ? "0" : "") + r;
  }

  function clipText(str, maxLen) {
    var s = String(str == null ? "" : str).replace(/\s+/g, " ").trim();
    if (!maxLen || s.length <= maxLen) return s;
    return s.slice(0, Math.max(1, maxLen - 2)).replace(/\s+$/, "") + "..";
  }

  function buildStatusSvg(state) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 14 14");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("ring");
    var c = document.createElementNS(SVG_NS, "circle");
    c.setAttribute("cx", "7");
    c.setAttribute("cy", "7");
    if (state === "working") {
      svg.classList.add("spin");
      var bg = document.createElementNS(SVG_NS, "circle");
      bg.setAttribute("cx", "7"); bg.setAttribute("cy", "7"); bg.setAttribute("r", "5");
      bg.setAttribute("fill", "none"); bg.setAttribute("stroke", "rgba(88,166,255,0.22)"); bg.setAttribute("stroke-width", "2");
      svg.appendChild(bg);
      c.setAttribute("r", "5"); c.setAttribute("fill", "none");
      c.setAttribute("stroke", "#58a6ff"); c.setAttribute("stroke-width", "2");
      c.setAttribute("stroke-linecap", "round"); c.setAttribute("stroke-dasharray", "12 22");
    } else if (state === "connected") {
      c.setAttribute("r", "4.8"); c.setAttribute("fill", "none");
      c.setAttribute("stroke", "#3fb950"); c.setAttribute("stroke-width", "2.2");
    } else if (state === "connecting" || state === "recovering") {
      svg.classList.add("pulse");
      c.setAttribute("r", "4.8"); c.setAttribute("fill", "none");
      c.setAttribute("stroke", "#d29922"); c.setAttribute("stroke-width", "2.2");
    } else {
      c.setAttribute("r", "3.6"); c.setAttribute("fill", "#7d8590");
    }
    svg.appendChild(c);
    return svg;
  }

  function storageKey() {
    try { return "ag_hud_pos:" + window.location.origin; } catch (_) { return "ag_hud_pos:default"; }
  }

  function loadPos(cb) {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        var key = storageKey();
        chrome.storage.local.get([key], function (res) {
          cb(res && res[key] ? res[key] : null);
        });
        return;
      }
    } catch (_) {}
    cb(null);
  }

  function savePos(pos) {
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        var data = {};
        data[storageKey()] = pos;
        chrome.storage.local.set(data);
      }
    } catch (_) {}
  }

  function createBridgeHUD(opts) {
    var cfg = opts || {};
    var host = null;
    var shadow = null;
    var mounted = false;
    var drawerOpen = false;
    var formOpen = false;
    var dedicated = false;
    var autoConnect = false;
    var currentState = "standby";
    var currentProvider = cfg.provider || { name: "Page" };
    var currentTabId = cfg.tabId != null ? cfg.tabId : null;
    var currentQuota = cfg.accountQuota || null;
    var pos = { x: null, y: 12 };
    var workStart = 0;
    var workTimer = null;
    var toastTimer = null;

    var wrap, pill, statusBox, timerEl, badgeEl, quotaChipEl, poolStatEl, dedicateSw, chevBtn;
    var drawer, qAcctEl, qTierEl, qStatusEl, qRemEl, qCallsEl, qNoteEl, queueTag, poolList, autoSw, schedList, formWrap, fName, fInt, fPrompt, toastEl;

    function clampAndApplyPos(nx, ny) {
      if (!wrap) return;
      var w = pill ? pill.offsetWidth : 240;
      var h = pill ? pill.offsetHeight : 36;
      var maxX = Math.max(8, window.innerWidth - w - 8);
      var maxY = Math.max(8, window.innerHeight - h - 8);
      var x = nx == null ? Math.max(8, window.innerWidth - w - 20) : Math.min(Math.max(8, nx), maxX);
      var y = ny == null ? 12 : Math.min(Math.max(8, ny), maxY);
      pos = { x: Math.round(x), y: Math.round(y) };
      wrap.style.left = pos.x + "px";
      wrap.style.top = pos.y + "px";
    }

    function onResize() { clampAndApplyPos(pos.x, pos.y); }

    function setState(state, detail) {
      var next = (state === "connecting" || state === "recovering" || state === "connected" || state === "working") ? state : "standby";
      currentState = next;
      if (statusBox) {
        statusBox.textContent = "";
        statusBox.appendChild(buildStatusSvg(next));
        statusBox.appendChild(timerEl);
        statusBox.title = detail ? String(detail) : next;
      }
      dedicated = next !== "standby";
      if (dedicateSw) dedicateSw.setAttribute("aria-checked", dedicated ? "true" : "false");
      if (next === "working") {
        if (!workTimer) {
          workStart = Date.now();
          if (timerEl) { timerEl.textContent = "00:00"; timerEl.classList.add("show"); }
          workTimer = setInterval(function () {
            if (timerEl) timerEl.textContent = fmtElapsed((Date.now() - workStart) / 1000);
          }, 1000);
        }
      } else {
        if (workTimer) { clearInterval(workTimer); workTimer = null; }
        if (timerEl) { timerEl.classList.remove("show"); timerEl.textContent = "00:00"; }
      }
    }

    function setProvider(provider) {
      currentProvider = provider || { name: "Page" };
      if (badgeEl) badgeEl.textContent = currentProvider.name || currentProvider.id || "Page";
    }

    function setAutoConnect(enabled) {
      autoConnect = Boolean(enabled);
      if (autoSw) autoSw.setAttribute("aria-checked", autoConnect ? "true" : "false");
    }

    function setAccountQuota(q) {
      var d = (q && typeof q === "object") ? q : {};
      currentQuota = d;
      var acct = d.account ? String(d.account).trim() : "";
      var tier = d.tier ? String(d.tier).trim() : "";
      var rem = d.remainingText ? String(d.remainingText).trim() : "";
      var rst = d.resetText ? String(d.resetText).trim() : "";
      var limited = Boolean(d.rateLimited);
      var limReason = d.rateLimitReason ? String(d.rateLimitReason).trim() : "";
      var todayCalls = Math.max(0, Number(d.todayCalls) || 0);
      var sessionCalls = Math.max(0, Number(d.sessionCalls) || 0);

      if (quotaChipEl) {
        var chipText = "";
        var chipCls = "quota-chip";
        if (limited) {
          chipCls = "quota-chip warn";
          chipText = todayCalls > 0 ? ("Limit \u00b7 " + todayCalls + "c") : "Limit";
        } else if (rem) {
          chipCls = "quota-chip ok";
          chipText = clipText(rem, 18);
        } else if (tier) {
          chipText = tier + (todayCalls > 0 ? " \u00b7 " + todayCalls + "c" : "");
        } else if (todayCalls > 0) {
          chipText = todayCalls + " calls";
        }
        if (chipText) {
          quotaChipEl.className = chipCls;
          quotaChipEl.textContent = chipText;
          quotaChipEl.style.display = "inline-block";
        } else {
          quotaChipEl.className = "quota-chip";
          quotaChipEl.textContent = "";
          quotaChipEl.style.display = "none";
        }
        var tips = [];
        if (acct) tips.push("Account: " + acct);
        if (tier) tips.push("Tier: " + tier);
        if (rem) tips.push("Quota: " + rem);
        if (todayCalls > 0 || sessionCalls > 0) tips.push("Today: " + todayCalls + " | Tab: " + sessionCalls);
        if (rst) tips.push("Reset: " + rst);
        if (limReason) tips.push("Limit: " + limReason);
        else if (limited) tips.push("Status: Rate limited");
        quotaChipEl.title = tips.join(" \u00b7 ");
      }

      if (qAcctEl) {
        qAcctEl.textContent = acct || "Active session";
        qAcctEl.title = acct || "Active session";
      }
      if (qTierEl) {
        qTierEl.textContent = tier;
        qTierEl.style.display = tier ? "inline-block" : "none";
      }
      if (qStatusEl) {
        qStatusEl.className = "tag " + (limited ? "limit" : "idle");
        qStatusEl.textContent = limited ? "LIMIT" : "OK";
      }
      if (qRemEl) {
        qRemEl.textContent = rem || "Quota: monitored";
        qRemEl.title = rem || "Quota: monitored";
      }
      if (qCallsEl) {
        qCallsEl.textContent = "Today: " + todayCalls + " | Tab: " + sessionCalls;
      }
      if (qNoteEl) {
        var note = limReason || rst;
        qNoteEl.textContent = note;
        qNoteEl.title = note;
        qNoteEl.className = "q-note" + (limited || limReason ? " warn" : "");
        qNoteEl.style.display = note ? "block" : "none";
      }
      if (mounted) clampAndApplyPos(pos.x, pos.y);
    }

    function renderPool(summary, topQueueDepth) {
      var idle = Number(summary && (summary.idleAiTabs != null ? summary.idleAiTabs : summary.idle)) || 0;
      var busy = Number(summary && (summary.busyAiTabs != null ? summary.busyAiTabs : summary.busy)) || 0;
      var qDepth = Number(topQueueDepth != null ? topQueueDepth : (summary && summary.queueDepth)) || 0;
      if (poolStatEl) poolStatEl.textContent = idle + " Idle / " + busy + " Busy";
      if (queueTag) queueTag.textContent = "Queue: " + qDepth;
      if (!poolList) return;
      poolList.textContent = "";
      var tabs = (summary && Array.isArray(summary.tabs)) ? summary.tabs : [];
      if (!tabs.length) {
        poolList.appendChild(el("div", "empty", "No connected tabs."));
        return;
      }
      for (var i = 0; i < tabs.length; i++) {
        var t = tabs[i] || {};
        var isCur = currentTabId != null && String(t.tabId) === String(currentTabId);
        var row = el("div", "row" + (isCur ? " current" : ""));
        var main = el("div", "row-main");
        var label = (t.platform || t.provider || "Tab") + (t.kind ? " / " + t.kind : "") + (isCur ? " (This Tab)" : "");
        var subText = label;
        var aq = t.accountQuota;
        if (aq && typeof aq === "object") {
          var qp = [];
          if (aq.tier) qp.push(String(aq.tier).trim());
          if (aq.rateLimited) qp.push("LIMIT");
          else if (aq.remainingText) qp.push(clipText(aq.remainingText, 18));
          var tc = Math.max(0, Number(aq.todayCalls) || 0);
          if (tc > 0) qp.push(tc + "c");
          if (qp.length) subText = label + " \u00b7 " + qp.join(" \u00b7 ");
        }
        main.appendChild(el("div", "row-title", t.title || label));
        var subEl = el("div", "row-sub", subText);
        subEl.title = subText;
        main.appendChild(subEl);
        var isRecovering = Boolean(t.state === "recovering" || t.status === "recovering");
        var isBusy = !isRecovering && Boolean(t.busy || t.status === "busy" || t.state === "busy" || t.state === "working");
        var tagCls = isRecovering ? "warn" : (isBusy ? "busy" : "idle");
        var tagTxt = isRecovering ? "RELOAD" : (isBusy ? "BUSY" : "IDLE");
        row.appendChild(main);
        row.appendChild(el("span", "tag " + tagCls, tagTxt));
        poolList.appendChild(row);
      }
    }

    function renderSchedules(list, runningIds) {
      if (!schedList) return;
      schedList.textContent = "";
      var items = Array.isArray(list) ? list : [];
      var runningSet = Array.isArray(runningIds) ? runningIds : [];
      if (!items.length) {
        schedList.appendChild(el("div", "empty", "No schedules configured."));
        return;
      }
      for (var i = 0; i < items.length; i++) {
        (function (s) {
          var row = el("div", "row");
          var main = el("div", "row-main");
          main.appendChild(el("div", "row-title", s.name || s.id || "Untitled"));
          var mins = Number(s.intervalMinutes) || 0;
          var isRunning = runningSet.indexOf(s.id) !== -1;
          var st = isRunning ? "running" : (s.lastStatus || (s.enabled === false ? "paused" : "ready"));
          main.appendChild(el("div", "row-sub", "every " + mins + "m - " + st));
          var acts = el("div", "row-acts");

          var runBtn = el("button", "icon-btn");
          runBtn.type = "button"; runBtn.title = "Run now"; runBtn.innerHTML = ICON_PLAY;
          runBtn.addEventListener("click", function () {
            if (typeof cfg.onScheduleTrigger === "function") cfg.onScheduleTrigger(s.id, s);
          });

          var pauseBtn = el("button", "btn sm", s.enabled === false ? "Resume" : "Pause");
          pauseBtn.type = "button";
          pauseBtn.addEventListener("click", function () {
            if (typeof cfg.onScheduleUpsert === "function") {
              cfg.onScheduleUpsert({
                id: s.id, name: s.name, intervalMinutes: s.intervalMinutes,
                promptTemplate: s.promptTemplate, enabled: s.enabled === false
              });
            }
          });

          var delBtn = el("button", "icon-btn");
          delBtn.type = "button"; delBtn.title = "Delete"; delBtn.innerHTML = ICON_TRASH;
          delBtn.addEventListener("click", function () {
            if (typeof cfg.onScheduleDelete === "function") cfg.onScheduleDelete(s.id, s);
          });

          acts.appendChild(runBtn); acts.appendChild(pauseBtn); acts.appendChild(delBtn);
          row.appendChild(main); row.appendChild(acts);
          schedList.appendChild(row);
        })(items[i]);
      }
    }

    function updatePoolSnapshot(snapshot) {
      if (!snapshot || typeof snapshot !== "object") return;
      if (snapshot.tabId != null) currentTabId = snapshot.tabId;
      if (snapshot.accountQuota) setAccountQuota(snapshot.accountQuota);
      if (snapshot.poolSummary) renderPool(snapshot.poolSummary, snapshot.queueDepth);
      var rawSched = snapshot.schedules || (snapshot.poolSummary && snapshot.poolSummary.schedules);
      var list = Array.isArray(rawSched) ? rawSched : (rawSched && Array.isArray(rawSched.schedules) ? rawSched.schedules : null);
      var runningIds = rawSched && Array.isArray(rawSched.runningIds) ? rawSched.runningIds : [];
      if (Array.isArray(list)) renderSchedules(list, runningIds);
    }

    function showToast(msg, tone) {
      if (!toastEl) return;
      toastEl.textContent = String(msg || "");
      toastEl.className = "toast surface show" + (tone ? " " + tone : "");
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function () {
        if (toastEl) toastEl.classList.remove("show");
      }, 2800);
    }

    function buildDom() {
      var style = document.createElement("style");
      style.textContent = CSS;
      shadow.appendChild(style);

      wrap = el("div", "wrap");
      pill = el("div", "pill surface");

      var grip = el("div", "grip");
      grip.title = "Drag HUD";
      grip.innerHTML = ICON_GRIP;

      var dragging = false, offX = 0, offY = 0;
      grip.addEventListener("pointerdown", function (e) {
        dragging = true;
        var rect = wrap.getBoundingClientRect();
        offX = e.clientX - rect.left;
        offY = e.clientY - rect.top;
        if (grip.setPointerCapture) grip.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      grip.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        clampAndApplyPos(e.clientX - offX, e.clientY - offY);
      });
      grip.addEventListener("pointerup", function (e) {
        if (!dragging) return;
        dragging = false;
        if (grip.releasePointerCapture) try { grip.releasePointerCapture(e.pointerId); } catch (_) {}
        savePos(pos);
      });

      statusBox = el("div", "status");
      timerEl = el("span", "timer", "00:00");
      badgeEl = el("span", "badge", currentProvider.name || "Page");
      quotaChipEl = el("span", "quota-chip");
      poolStatEl = el("span", "pool-stat", "0 Idle / 0 Busy");

      dedicateSw = el("button", "sw");
      dedicateSw.type = "button";
      dedicateSw.setAttribute("role", "switch");
      dedicateSw.setAttribute("aria-label", "Dedicate tab");
      dedicateSw.setAttribute("aria-checked", "false");
      dedicateSw.addEventListener("click", function () {
        dedicated = !dedicated;
        dedicateSw.setAttribute("aria-checked", dedicated ? "true" : "false");
        if (typeof cfg.onToggleDedicate === "function") cfg.onToggleDedicate(dedicated);
      });

      chevBtn = el("button", "icon-btn chev");
      chevBtn.type = "button";
      chevBtn.setAttribute("aria-label", "Toggle drawer");
      chevBtn.innerHTML = ICON_CHEVRON;
      chevBtn.addEventListener("click", function () {
        drawerOpen = !drawerOpen;
        chevBtn.classList.toggle("open", drawerOpen);
        drawer.classList.toggle("open", drawerOpen);
      });

      pill.appendChild(grip); pill.appendChild(statusBox); pill.appendChild(badgeEl);
      pill.appendChild(quotaChipEl); pill.appendChild(poolStatEl); pill.appendChild(el("span", "sep"));
      pill.appendChild(dedicateSw); pill.appendChild(chevBtn);

      drawer = el("div", "drawer surface");

      var s0 = el("div", "sec");
      var s0h = el("div", "sec-hdr");
      s0h.appendChild(el("span", "", "Account & Quota"));
      var refQuotaBtn = el("button", "btn sm", "Refresh");
      refQuotaBtn.type = "button";
      refQuotaBtn.addEventListener("click", function () {
        if (typeof cfg.onRefreshQuota === "function") cfg.onRefreshQuota();
      });
      s0h.appendChild(refQuotaBtn);
      var qCard = el("div", "quota-card");
      var qRow1 = el("div", "q-row");
      var qAcctWrap = el("div", "q-acct-wrap");
      qAcctEl = el("span", "q-acct", "Active session");
      qTierEl = el("span", "meta-tag");
      qTierEl.style.display = "none";
      qAcctWrap.appendChild(qAcctEl); qAcctWrap.appendChild(qTierEl);
      qStatusEl = el("span", "tag idle", "OK");
      qRow1.appendChild(qAcctWrap); qRow1.appendChild(qStatusEl);
      var qRow2 = el("div", "q-row");
      qRemEl = el("span", "q-sub", "Quota: monitored");
      qCallsEl = el("span", "q-sub", "Today: 0 | Tab: 0");
      qRow2.appendChild(qRemEl); qRow2.appendChild(qCallsEl);
      qNoteEl = el("div", "q-note");
      qNoteEl.style.display = "none";
      qCard.appendChild(qRow1); qCard.appendChild(qRow2); qCard.appendChild(qNoteEl);
      s0.appendChild(s0h); s0.appendChild(qCard);

      var s1 = el("div", "sec");
      var s1h = el("div", "sec-hdr");
      s1h.appendChild(el("span", "", "Tab Pool"));
      queueTag = el("span", "meta-tag", "Queue: 0");
      s1h.appendChild(queueTag);
      poolList = el("div", "list");
      poolList.appendChild(el("div", "empty", "No connected tabs."));
      s1.appendChild(s1h); s1.appendChild(poolList);

      var s2 = el("div", "sec");
      s2.appendChild(el("div", "sec-hdr", "Quick Actions"));
      var actBar = el("div", "actions-bar");
      var snapBtn = el("button", "btn", "Capture Snapshot");
      snapBtn.type = "button";
      snapBtn.addEventListener("click", function () {
        if (typeof cfg.onCaptureSnapshot === "function") cfg.onCaptureSnapshot();
      });
      var autoWrap = el("div", "auto-wrap");
      autoWrap.appendChild(el("span", "", "Auto-Connect"));
      autoSw = el("button", "sw");
      autoSw.type = "button"; autoSw.setAttribute("role", "switch");
      autoSw.setAttribute("aria-label", "Auto-Connect");
      autoSw.setAttribute("aria-checked", autoConnect ? "true" : "false");
      autoSw.addEventListener("click", function () {
        setAutoConnect(!autoConnect);
        if (typeof cfg.onToggleAutoConnect === "function") cfg.onToggleAutoConnect(autoConnect);
      });
      autoWrap.appendChild(autoSw);
      actBar.appendChild(snapBtn); actBar.appendChild(autoWrap);
      s2.appendChild(actBar);

      var s3 = el("div", "sec");
      var s3h = el("div", "sec-hdr");
      s3h.appendChild(el("span", "", "Schedules"));
      var newBtn = el("button", "btn sm", "+ New");
      newBtn.type = "button";
      newBtn.addEventListener("click", function () {
        formOpen = !formOpen;
        formWrap.classList.toggle("open", formOpen);
      });
      s3h.appendChild(newBtn);

      formWrap = el("form", "form");
      var fRow = el("div", "form-row");
      fName = el("input", "inp"); fName.type = "text"; fName.placeholder = "Schedule name"; fName.required = true;
      fInt = el("input", "inp"); fInt.type = "number"; fInt.min = "1"; fInt.value = "30"; fInt.style.width = "76px"; fInt.title = "Interval (minutes)";
      fRow.appendChild(fName); fRow.appendChild(fInt);
      fPrompt = el("textarea", "inp"); fPrompt.placeholder = "Prompt template..."; fPrompt.required = true;
      var saveBtn = el("button", "btn primary", "Save Schedule"); saveBtn.type = "submit";
      formWrap.appendChild(fRow); formWrap.appendChild(fPrompt); formWrap.appendChild(saveBtn);
      formWrap.addEventListener("submit", function (e) {
        e.preventDefault();
        var name = fName.value.trim();
        var prompt = fPrompt.value.trim();
        var mins = Math.max(1, Number(fInt.value) || 30);
        if (!name || !prompt) return;
        if (typeof cfg.onScheduleUpsert === "function") {
          cfg.onScheduleUpsert({ name: name, intervalMinutes: mins, promptTemplate: prompt, enabled: true });
        }
        fName.value = ""; fPrompt.value = ""; fInt.value = "30";
        formOpen = false; formWrap.classList.remove("open");
      });

      schedList = el("div", "list");
      schedList.appendChild(el("div", "empty", "No schedules configured."));
      s3.appendChild(s3h); s3.appendChild(formWrap); s3.appendChild(schedList);

      drawer.appendChild(s0); drawer.appendChild(s1); drawer.appendChild(s2); drawer.appendChild(s3);
      wrap.appendChild(pill); wrap.appendChild(drawer);
      toastEl = el("div", "toast surface");
      shadow.appendChild(wrap); shadow.appendChild(toastEl);
      setState(currentState);
      setAccountQuota(currentQuota);
    }

    function mount() {
      if (mounted) return;
      var existing = document.getElementById(HOST_ID);
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      host = document.createElement("div");
      host.id = HOST_ID;
      shadow = host.attachShadow({ mode: "open" });
      buildDom();
      (document.body || document.documentElement).appendChild(host);
      mounted = true;
      window.addEventListener("resize", onResize);
      clampAndApplyPos(null, 12);
      loadPos(function (saved) {
        if (mounted && saved && typeof saved.x === "number" && typeof saved.y === "number") {
          clampAndApplyPos(saved.x, saved.y);
        }
      });
    }

    function unmount() {
      if (!mounted) return;
      mounted = false;
      window.removeEventListener("resize", onResize);
      if (workTimer) { clearInterval(workTimer); workTimer = null; }
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      if (host && host.parentNode) host.parentNode.removeChild(host);
      host = null; shadow = null;
    }

    return {
      mount: mount,
      unmount: unmount,
      setState: setState,
      setProvider: setProvider,
      setAutoConnect: setAutoConnect,
      setAccountQuota: setAccountQuota,
      updatePoolSnapshot: updatePoolSnapshot,
      showToast: showToast
    };
  }

  global.__AG_BRIDGE_HUD__ = { createBridgeHUD: createBridgeHUD };
})(typeof window !== "undefined" ? window : globalThis);
