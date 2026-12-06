import { WebSocketServer } from "ws";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { BRIDGE_HOST, BRIDGE_PORT, HUB_IDLE_SHUTDOWN_MS, MEDIA_DIR, ORIGIN_TO_PLATFORM, PLATFORM_PREFERENCE, ensureHubToken, isAllowedBrowserOrigin, log, verifyToken } from "./constants.mjs";
import { buildPromptBundle } from "./context-builder.mjs";
import { BridgeScheduler } from "./scheduler.mjs";

const MIME_TO_EXT = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif"
};

function persistInlineMedia(mediaList) {
    if (!Array.isArray(mediaList) || !mediaList.length) return [];
    const results = [];
    for (const raw of mediaList) {
        if (!raw || typeof raw !== "object") continue;
        const { dataUrl, ...rest } = raw;
        if (typeof dataUrl === "string") {
            const m = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
            if (m) {
                const mimeType = m[1].toLowerCase();
                const ext = MIME_TO_EXT[mimeType] || "png";
                const buf = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
                if (buf.length > 0 && buf.length <= 20 * 1024 * 1024) {
                    fs.mkdirSync(MEDIA_DIR, { recursive: true });
                    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
                    const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
                    const filePath = path.join(MEDIA_DIR, `media_${stamp}_${hash}.${ext}`);
                    fs.writeFileSync(filePath, buf);
                    results.push({ ...rest, mimeType, bytes: buf.length, localPath: filePath });
                    continue;
                }
            }
        }
        results.push(rest);
    }
    return results;
}

const DELIVERY_CONFIRM_MS = Number(process.env.BRIDGE_DELIVERY_CONFIRM_MS) || 20000;
const FIRST_TOKEN_MS = Number(process.env.BRIDGE_FIRST_TOKEN_MS) || 60000;
const rawMaxReload = process.env.BRIDGE_MAX_RELOAD_RETRIES;
const MAX_RELOAD_RETRIES = rawMaxReload !== undefined && rawMaxReload !== "" && Number.isFinite(Number(rawMaxReload))
    ? Math.max(0, Number(rawMaxReload))
    : 2;
const RELOAD_WAIT_MS = Number(process.env.BRIDGE_RELOAD_WAIT_MS) || 30000;
const HEARTBEAT_INTERVAL_MS = Number(process.env.BRIDGE_HEARTBEAT_MS) || 20000;
const HEARTBEAT_MAX_MISSES = Math.max(1, Number(process.env.BRIDGE_HEARTBEAT_MISSES) || 3);

const hubToken = ensureHubToken(), startedAt = Date.now();
const tabPool = new Map(), agentSockets = new Set(), pendingTabCalls = new Map(), reconnectWaiters = new Map(), waitQueue = [];
let coordinatorSocket = null, idleSince = null;

function normalizeChromeTabId(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}
function normalizeAccountQuota(v, fallback = null) {
    return (v && typeof v === "object") ? { ...(fallback || {}), ...v } : fallback;
}

function safeSend(ws, obj) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
}

function buildPoolSnapshot() {
    const tabs = Array.from(tabPool.values()).filter((t) => t.ws?.readyState === 1 || t.state === "recovering").map((t) => ({
        tabId: t.tabId, kind: t.kind, platform: t.platform, state: t.state, url: t.url || "",
        title: t.title || t.platform, chatKey: t.chatKey || "", isEmptyChat: Boolean(t.isEmptyChat),
        boundSessionCount: t.boundSessions.size, completedCount: t.completedCount, lastUsedAt: t.lastUsedAt,
        chromeTabId: t.chromeTabId ?? null, accountQuota: t.accountQuota || null
    }));
    return {
        type: "pool:snapshot",
        poolSummary: {
            tabs, totalTabs: tabs.length,
            idleAiTabs: tabs.filter((t) => t.kind === "ai" && t.state === "idle").length,
            busyAiTabs: tabs.filter((t) => t.kind === "ai" && (t.state === "busy" || t.state === "recovering")).length,
            recoveringAiTabs: tabs.filter((t) => t.kind === "ai" && t.state === "recovering").length,
            workspaceTabs: tabs.filter((t) => t.kind === "workspace").length,
            coordinatorConnected: Boolean(coordinatorSocket?.readyState === 1),
            agentCount: agentSockets.size
        },
        queueDepth: waitQueue.length,
        schedules: scheduler.getPublicSummary()
    };
}
function broadcastSnapshot() {
    const snap = buildPoolSnapshot();
    for (const tab of tabPool.values()) safeSend(tab.ws, snap);
    if (coordinatorSocket) safeSend(coordinatorSocket, snap);
}

function callSocket(ws, type, payload = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
        if (!ws || ws.readyState !== 1) {
            const err = new Error("Target browser tab socket is not connected.");
            err.code = "TAB_DISCONNECTED";
            return reject(err);
        }
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
            pendingTabCalls.delete(id);
            const err = new Error(`Bridge request '${type}' timed out after ${Math.round(timeoutMs / 1000)}s.`);
            err.code = "SOCKET_TIMEOUT";
            reject(err);
        }, timeoutMs);
        pendingTabCalls.set(id, { ws, type, resolve, reject, timer });
        if (!safeSend(ws, { id, type, ...payload })) {
            clearTimeout(timer); pendingTabCalls.delete(id);
            const err = new Error("Failed to send message to browser tab.");
            err.code = "TAB_DISCONNECTED";
            reject(err);
        }
    });
}
function rejectPendingForSocket(ws, reason = "Browser tab disconnected before completing the request.") {
    for (const [id, e] of pendingTabCalls.entries()) {
        if (e.ws === ws) {
            clearTimeout(e.timer); pendingTabCalls.delete(id);
            const err = new Error(reason);
            err.code = "TAB_DISCONNECTED";
            e.reject(err);
        }
    }
}

function cancelReconnectWaiter(tabId) {
    const w = reconnectWaiters.get(tabId);
    if (w) { clearTimeout(w.timer); reconnectWaiters.delete(tabId); }
}
function waitForTabReconnect(tabId, timeoutMs = RELOAD_WAIT_MS) {
    cancelReconnectWaiter(tabId);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reconnectWaiters.delete(tabId);
            const cur = tabPool.get(tabId);
            if (cur && cur.ws?.readyState !== 1) { tabPool.delete(tabId); drainQueue(); }
            const err = new Error(`Timed out waiting ${Math.round(timeoutMs / 1000)}s for reloaded tab '${tabId}' to reconnect.`);
            err.code = "RECONNECT_TIMEOUT";
            reject(err);
        }, timeoutMs);
        reconnectWaiters.set(tabId, { resolve, reject, timer });
    });
}
function hasPendingReconnectForPlatform(platform) {
    for (const tid of reconnectWaiters.keys()) {
        const t = tabPool.get(tid);
        if (!t || !platform || t.platform === platform) return true;
    }
    return false;
}

const matchesLiveAi = (t, plat) => t.kind === "ai" && t.ws?.readyState === 1 && (!plat || plat === "auto" || t.platform === plat);
const matchesPoolAi = (t, plat) => t.kind === "ai" && (t.ws?.readyState === 1 || t.state === "recovering") && (!plat || plat === "auto" || t.platform === plat);
function countMatchingAi(plat, excludeTabIds = null) {
    let n = 0;
    for (const t of tabPool.values()) {
        if (excludeTabIds && excludeTabIds.has(t.tabId)) continue;
        if (matchesPoolAi(t, plat)) n++;
    }
    return n;
}

function pickIdleTab(plat, sessionKey, excludeTabIds = null) {
    const allCands = [];
    for (const t of tabPool.values()) {
        if (t.state !== "idle" || !matchesLiveAi(t, plat)) continue;
        if (excludeTabIds && excludeTabIds.has(t.tabId)) continue;
        allCands.push(t);
    }
    if (!allCands.length) return null;
    const healthy = allCands.filter((t) => !t.accountQuota?.rateLimited);
    const cands = healthy.length ? healthy : allCands;
    if (sessionKey) { const bound = cands.find((t) => t.boundSessions.has(sessionKey)); if (bound) return bound; }
    cands.sort((a, b) => {
        if (!plat || plat === "auto") {
            const pa = PLATFORM_PREFERENCE.indexOf(a.platform), pb = PLATFORM_PREFERENCE.indexOf(b.platform);
            const ra = pa === -1 ? 99 : pa, rb = pb === -1 ? 99 : pb;
            if (ra !== rb) return ra - rb;
        }
        const ua = a.boundSessions.size === 0 ? (a.isEmptyChat ? 0 : 1) : 2;
        const ub = b.boundSessions.size === 0 ? (b.isEmptyChat ? 0 : 1) : 2;
        return ua !== ub ? ua - ub : a.lastUsedAt - b.lastUsedAt;
    });
    return cands[0];
}

function acquireTab({ platform = "auto", sessionKey = "default", timeoutMs = 940000, excludeTabIds = null } = {}) {
    const plat = String(platform || "auto").trim().toLowerCase() || "auto";
    if (countMatchingAi(plat, excludeTabIds) === 0) {
        return Promise.reject(new Error(`No dedicated ${plat === "auto" ? "Web AI" : plat} browser tab is connected. Click the Bridge HUD on Gemini, Claude, ChatGPT, Grok, AI Studio, or DeepSeek to dedicate a tab. (Powered by Trignod.ai)`));
    }
    const immediate = pickIdleTab(plat, sessionKey, excludeTabIds);
    if (immediate) { immediate.state = "busy"; broadcastSnapshot(); return Promise.resolve(immediate); }
    return new Promise((resolve, reject) => {
        const item = { plat, sessionKey, excludeTabIds, resolve, reject, timer: null };
        item.timer = setTimeout(() => {
            const idx = waitQueue.indexOf(item); if (idx >= 0) waitQueue.splice(idx, 1);
            broadcastSnapshot(); reject(new Error(`Timed out waiting in queue for an idle ${plat} tab.`));
        }, timeoutMs);
        waitQueue.push(item); broadcastSnapshot();
    });
}
function drainQueue() {
    for (let i = 0; i < waitQueue.length; ) {
        const w = waitQueue[i];
        if (countMatchingAi(w.plat, w.excludeTabIds) === 0) {
            clearTimeout(w.timer); waitQueue.splice(i, 1);
            w.reject(new Error(`All dedicated ${w.plat} tabs disconnected while request was queued.`)); continue;
        }
        const tab = pickIdleTab(w.plat, w.sessionKey, w.excludeTabIds);
        if (tab) { clearTimeout(w.timer); waitQueue.splice(i, 1); tab.state = "busy"; w.resolve(tab); } else i++;
    }
    broadcastSnapshot();
}
function releaseTab(tab) {
    if (tab && tabPool.get(tab.tabId) === tab) {
        if (tab.ws?.readyState === 1) tab.state = "idle";
        else tabPool.delete(tab.tabId);
    }
    drainQueue();
}

function isRecoverableError(err) {
    if (!err || err.rateLimited === true) return false;
    const code = String(err.code || "").toUpperCase();
    if (code === "DELIVERY_TIMEOUT" || code === "FIRST_TOKEN_TIMEOUT" || code === "SOCKET_TIMEOUT" || code === "TAB_DISCONNECTED") return true;
    const msg = String(err.message || err || "").toLowerCase();
    return msg.includes("timed out") || msg.includes("disconnected") || msg.includes("not connected") || msg.includes("heartbeat") || msg.includes("failed to send message");
}
function extractPromptFingerprint(prompt = "", task = "") {
    const cleanTask = String(task || "").replace(/\s+/g, " ").trim();
    if (cleanTask.replace(/\s+/g, "").length >= 12) return cleanTask.slice(0, 48);
    return String(prompt || "").replace(/\s+/g, " ").trim().slice(0, 48);
}

async function executeWithRecovery({ platform = "auto", sessionKey = "default", task = "", extractMedia = false, useExtensions = [], prepareAttempt }) {
    const plat = String(platform || "auto").trim().toLowerCase() || "auto";
    const excludedTabs = new Set();
    let lastErr = null;

    while (true) {
        let tab = await acquireTab({ platform: plat, sessionKey, excludeTabIds: excludedTabs });
        let reloadAttempts = 0, cachedPrompt = "", lastFingerprint = "", tabSucceeded = false;

        while (true) {
            try {
                if (coordinatorSocket?.readyState === 1 && tab.chromeTabId != null) {
                    safeSend(coordinatorSocket, { type: "wake_tab", chromeTabId: tab.chromeTabId });
                }
                if (reloadAttempts > 0) {
                    const cs = await callSocket(tab.ws, "check_session", { promptFingerprint: lastFingerprint }, 15000);
                    if (cs.chatKey) tab.chatKey = cs.chatKey;
                    if (typeof cs.isEmptyChat === "boolean") tab.isEmptyChat = cs.isEmptyChat;
                    if (cs.hasPrompt && !cs.streaming && cs.lastReply) {
                        if (sessionKey) tab.boundSessions.add(sessionKey);
                        tab.completedCount++; tab.lastUsedAt = Date.now(); tab.isEmptyChat = false;
                        tabSucceeded = true; releaseTab(tab);
                        return { reply: String(cs.lastReply), media: [], tabId: tab.tabId, platform: tab.platform, chatKey: cs.chatKey || tab.chatKey || "", recovered: true };
                    }
                    const prompt = await prepareAttempt(tab, cs, cachedPrompt);
                    cachedPrompt = prompt;
                    lastFingerprint = extractPromptFingerprint(prompt, task);
                    const msg = await callSocket(tab.ws, "prompt", {
                        prompt, extractMedia: Boolean(extractMedia), useExtensions,
                        deliveryConfirmMs: DELIVERY_CONFIRM_MS, firstTokenMs: FIRST_TOKEN_MS, promptFingerprint: lastFingerprint
                    }, 940000);
                    if (sessionKey) tab.boundSessions.add(sessionKey);
                    tab.completedCount++; tab.lastUsedAt = Date.now(); tab.isEmptyChat = false;
                    if (msg.chatKey) tab.chatKey = msg.chatKey;
                    tabSucceeded = true; releaseTab(tab);
                    return { reply: String(msg.reply ?? ""), media: persistInlineMedia(msg.media), tabId: tab.tabId, platform: tab.platform, chatKey: msg.chatKey || tab.chatKey || "", recovered: true };
                }

                const prompt = await prepareAttempt(tab, null, "");
                cachedPrompt = prompt;
                lastFingerprint = extractPromptFingerprint(prompt, task);
                const msg = await callSocket(tab.ws, "prompt", {
                    prompt, extractMedia: Boolean(extractMedia), useExtensions,
                    deliveryConfirmMs: DELIVERY_CONFIRM_MS, firstTokenMs: FIRST_TOKEN_MS, promptFingerprint: lastFingerprint
                }, 940000);
                if (sessionKey) tab.boundSessions.add(sessionKey);
                tab.completedCount++; tab.lastUsedAt = Date.now(); tab.isEmptyChat = false;
                if (msg.chatKey) tab.chatKey = msg.chatKey;
                tabSucceeded = true; releaseTab(tab);
                return { reply: String(msg.reply ?? ""), media: persistInlineMedia(msg.media), tabId: tab.tabId, platform: tab.platform, chatKey: msg.chatKey || tab.chatKey || "" };
            } catch (err) {
                lastErr = err;
                const canReload = !err?.rateLimited && isRecoverableError(err) && reloadAttempts < MAX_RELOAD_RETRIES
                    && coordinatorSocket?.readyState === 1 && (tab.chromeTabId != null || Boolean(tab.url));
                if (!canReload) break;
                reloadAttempts += 1;
                tab.state = "recovering";
                broadcastSnapshot();
                const reconnectP = waitForTabReconnect(tab.tabId, RELOAD_WAIT_MS);
                reconnectP.catch(() => {});
                try {
                    const rr = await callSocket(coordinatorSocket, "reload_tab", { tabId: tab.tabId, chromeTabId: tab.chromeTabId, url: tab.url || "" }, 15000);
                    if (rr && rr.ok === false) throw new Error(rr.error || "Coordinator failed to reload tab.");
                    tab = await reconnectP;
                } catch (_reloadErr) {
                    cancelReconnectWaiter(tab.tabId);
                    break;
                }
            }
        }

        if (!tabSucceeded) {
            const cur = tabPool.get(tab.tabId);
            if (cur) {
                if (cur.ws?.readyState === 1) releaseTab(cur);
                else { tabPool.delete(tab.tabId); drainQueue(); }
            } else drainQueue();
        }
        excludedTabs.add(tab.tabId);
        if (lastErr && (lastErr.rateLimited || isRecoverableError(lastErr)) && countMatchingAi(plat, excludedTabs) > 0) continue;
        throw lastErr || new Error("Browser tab task failed.");
    }
}

async function runRawPrompt({ platform = "auto", prompt = "", sessionKey = "default", extractMedia = false, useExtensions = [] }) {
    return executeWithRecovery({
        platform, sessionKey, task: prompt, extractMedia, useExtensions,
        prepareAttempt: async () => prompt
    });
}

async function runConsult(params = {}) {
    const sessionKey = String(params.sessionKey || params.projectRoot || "default");
    return executeWithRecovery({
        platform: params.platform || "auto",
        sessionKey,
        task: params.task || "",
        extractMedia: Boolean(params.extractMedia),
        useExtensions: Array.isArray(params.useExtensions) ? params.useExtensions : [],
        prepareAttempt: async (tab, reloadChatInfo, cachedPrompt) => {
            const chatInfo = reloadChatInfo || await callSocket(tab.ws, "check_session", {}, 15000);
            if (chatInfo.chatKey) tab.chatKey = chatInfo.chatKey;
            if (typeof chatInfo.isEmptyChat === "boolean") tab.isEmptyChat = chatInfo.isEmptyChat;
            if (reloadChatInfo && cachedPrompt && !chatInfo.isEmptyChat) return cachedPrompt;
            return buildPromptBundle({
                sessionKey: `${tab.tabId}:${sessionKey}`, chatInfo,
                projectRoot: params.projectRoot || "", conversation_history_and_context: params.conversation_history_and_context || "",
                task: params.task || "", filePaths: Array.isArray(params.filePaths) ? params.filePaths : [],
                useExtensions: Array.isArray(params.useExtensions) ? params.useExtensions : [], extractMedia: Boolean(params.extractMedia)
            });
        }
    });
}

async function runCollectSnapshot(params = {}) {
    const { tabId, urlPattern = "", selector = "", maxChars = 12000, pipeToPlatform = "", pipePrompt = "", skipSave = false } = params;
    let targetWs = tabId && tabPool.get(tabId)?.ws?.readyState === 1 ? tabPool.get(tabId).ws : null;
    if (!targetWs && urlPattern) {
        const pat = String(urlPattern).toLowerCase();
        for (const t of tabPool.values()) if (t.ws.readyState === 1 && String(t.url || "").toLowerCase().includes(pat)) { targetWs = t.ws; break; }
    }
    if (!targetWs) for (const t of tabPool.values()) if (t.ws.readyState === 1 && (t.kind === "collector" || t.kind === "workspace")) { targetWs = t.ws; break; }
    if (!targetWs && coordinatorSocket?.readyState === 1) targetWs = coordinatorSocket;
    if (!targetWs) throw new Error("No matching dedicated tab or extension coordinator available to collect page content.");
    const raw = await callSocket(targetWs, "collect_dom", { urlPattern, selector, maxChars }, 30000);
    const src = raw?.snapshot || raw || {};
    const snapshot = { url: String(src.url || ""), title: String(src.title || ""), content: String(src.content ?? src.text ?? ""), links: Array.isArray(src.links) ? src.links : [], media: persistInlineMedia(src.media) };
    const snapshotPath = skipSave ? null : scheduler.saveSnapshot(snapshot).snapshotPath;
    let aiReply = null;
    if (pipePrompt) {
        const res = await runRawPrompt({ platform: pipeToPlatform || "auto", prompt: `${pipePrompt}\n\n--- Page Snapshot (${snapshot.title || snapshot.url}) ---\n${snapshot.content}`, sessionKey: `collect:${snapshot.url || "page"}` });
        aiReply = res.reply;
    }
    return { snapshotPath, snapshot, aiReply };
}

async function handleAgentRpc(action, params = {}) {
    if (action === "consult") return runConsult(params);
    if (action === "pool_status") {
        const plat = params.platform ? String(params.platform).toLowerCase() : "", snap = buildPoolSnapshot();
        const tabs = plat ? snap.poolSummary.tabs.filter((t) => t.platform === plat) : snap.poolSummary.tabs;
        return { ...snap.poolSummary, tabs, queueDepth: snap.queueDepth, uptimeMs: Date.now() - startedAt, schedules: snap.schedules };
    }
    if (action === "workspace_query") {
        const target = String(params.target || "").toLowerCase();
        let match = null;
        for (const t of tabPool.values()) {
            if (t.ws.readyState === 1 && (t.platform === target || (target === "gemini_scheduled" && t.platform === "gemini" && String(t.url || "").includes("/scheduled")))) { match = t; break; }
        }
        if (!match) throw new Error(`No dedicated '${target}' browser tab is connected. Open ${target} and dedicate the tab in the Bridge HUD.`);
        const res = await callSocket(match.ws, "workspace_action", params, 30000);
        return res.workspaceData ?? res;
    }
    if (action === "collect_snapshot") return runCollectSnapshot(params);
    if (action === "schedule_manage") {
        const op = String(params.op || "list").toLowerCase();
        const targetId = params.scheduleId || params.id || params.schedule?.id;
        if (op === "list") return { schedules: scheduler.list() };
        if (op === "upsert") return { schedule: scheduler.upsert(params.schedule || {}) };
        if (op === "remove") return scheduler.remove(targetId);
        if (op === "run_now") return { run: await scheduler.runNow(targetId) };
        if (op === "history") return { history: scheduler.getHistory(params.limit || 20) };
        throw new Error(`Unsupported schedule operation: ${op}`);
    }
    throw new Error(`Unknown RPC action: ${action}`);
}

function handleBrowserSocket(ws, origin) {
    ws.missedPongs = 0; ws.on("pong", () => { ws.missedPongs = 0; });
    if (origin.startsWith("chrome-extension://")) coordinatorSocket = ws;
    else {
        const meta = ORIGIN_TO_PLATFORM[origin] || { platform: "gemini", kind: "ai" }, fid = `tab-${crypto.randomUUID().slice(0, 8)}`;
        const holdForReconnect = hasPendingReconnectForPlatform(meta.platform);
        ws._tabId = fid;
        tabPool.set(fid, {
            tabId: fid, ws, kind: meta.kind, platform: meta.platform, url: origin, title: meta.platform, chatKey: origin,
            isEmptyChat: false, state: holdForReconnect ? "recovering" : "idle", boundSessions: new Set(),
            completedCount: 0, lastUsedAt: 0, capabilities: {}, chromeTabId: null, accountQuota: null
        });
        if (holdForReconnect) {
            const fallbackTimer = setTimeout(() => {
                const cur = tabPool.get(fid);
                if (ws._tabId === fid && cur && cur.ws === ws && cur.state === "recovering" && !reconnectWaiters.has(fid)) {
                    cur.state = "idle"; drainQueue();
                }
            }, 300);
            fallbackTimer.unref?.();
        }
    }
    drainQueue();
    ws.on("message", async (raw) => {
        ws.missedPongs = 0;
        let msg; try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
        if (msg.id && pendingTabCalls.has(msg.id) && msg.type !== "tab:register" && msg.type !== "tab:status") {
            const e = pendingTabCalls.get(msg.id); clearTimeout(e.timer); pendingTabCalls.delete(msg.id);
            const ownerTab = (msg.tabId && tabPool.get(msg.tabId)) || (ws._tabId && tabPool.get(ws._tabId));
            if (ownerTab && ownerTab.tabId !== "ext-coordinator") {
                const cid = normalizeChromeTabId(msg.chromeTabId);
                if (cid !== null) ownerTab.chromeTabId = cid;
                if (msg.accountQuota && typeof msg.accountQuota === "object") ownerTab.accountQuota = normalizeAccountQuota(msg.accountQuota, ownerTab.accountQuota);
                if (msg.rateLimited) ownerTab.accountQuota = { ...(ownerTab.accountQuota || {}), rateLimited: true, rateLimitReason: ownerTab.accountQuota?.rateLimitReason || String(msg.error || "Rate limited") };
            }
            if (msg.error || msg.ok === false) {
                const err = new Error(msg.error || "Browser tab task failed.");
                err.code = msg.errorCode || "";
                err.rateLimited = Boolean(msg.rateLimited || msg.accountQuota?.rateLimited);
                return e.reject(err);
            }
            return e.resolve(msg);
        }
        if (msg.id === undefined && (msg.reply !== undefined || msg.chatKey !== undefined)) {
            for (const [pid, e] of pendingTabCalls.entries()) {
                if (e.ws === ws && ((e.type === "prompt" && msg.reply !== undefined) || (e.type === "check_session" && msg.chatKey !== undefined))) {
                    clearTimeout(e.timer); pendingTabCalls.delete(pid);
                    if (msg.error) {
                        const err = new Error(msg.error);
                        err.code = msg.errorCode || "";
                        err.rateLimited = Boolean(msg.rateLimited);
                        return e.reject(err);
                    }
                    return e.resolve(msg);
                }
            }
        }
        if (msg.type === "tab:register") {
            if (msg.kind === "extension_coordinator" || msg.tabId === "ext-coordinator") {
                if (ws._tabId) { tabPool.delete(ws._tabId); ws._tabId = null; }
                coordinatorSocket = ws; return broadcastSnapshot();
            }
            const nextId = String(msg.tabId || ws._tabId || `tab-${crypto.randomUUID().slice(0, 8)}`), prev = ws._tabId ? tabPool.get(ws._tabId) : null;
            if (ws._tabId && ws._tabId !== nextId) tabPool.delete(ws._tabId);
            const ex = tabPool.get(nextId); if (ex && ex.ws !== ws) ex.ws._tabId = null;
            ws._tabId = nextId;
            const waiter = reconnectWaiters.get(nextId);
            const entry = {
                tabId: nextId, ws, kind: msg.kind || ex?.kind || prev?.kind || "ai", platform: msg.platform || ex?.platform || prev?.platform || "gemini",
                url: msg.url || ex?.url || origin, title: msg.title || ex?.title || msg.platform || "Tab", chatKey: msg.chatKey || ex?.chatKey || origin,
                isEmptyChat: msg.isEmptyChat !== undefined ? Boolean(msg.isEmptyChat) : Boolean(ex?.isEmptyChat),
                state: waiter ? "busy" : (ex?.state === "busy" && ex.ws === ws ? "busy" : "idle"),
                boundSessions: ex?.boundSessions || prev?.boundSessions || new Set(),
                completedCount: ex?.completedCount || prev?.completedCount || 0, lastUsedAt: ex?.lastUsedAt || 0, capabilities: msg.capabilities || {},
                chromeTabId: normalizeChromeTabId(msg.chromeTabId) ?? ex?.chromeTabId ?? prev?.chromeTabId ?? null,
                accountQuota: normalizeAccountQuota(msg.accountQuota, ex?.accountQuota ?? prev?.accountQuota ?? null)
            };
            tabPool.set(nextId, entry);
            if (waiter) {
                clearTimeout(waiter.timer); reconnectWaiters.delete(nextId);
                broadcastSnapshot(); waiter.resolve(entry); return;
            }
            return drainQueue();
        }
        if (msg.type === "tab:status" && ws._tabId && tabPool.has(ws._tabId)) {
            const t = tabPool.get(ws._tabId);
            if (msg.chatKey !== undefined) t.chatKey = msg.chatKey;
            if (msg.title !== undefined) t.title = msg.title;
            if (msg.url !== undefined) t.url = msg.url;
            if (msg.isEmptyChat !== undefined) t.isEmptyChat = Boolean(msg.isEmptyChat);
            const cid = normalizeChromeTabId(msg.chromeTabId);
            if (cid !== null) t.chromeTabId = cid;
            if (msg.accountQuota && typeof msg.accountQuota === "object") t.accountQuota = normalizeAccountQuota(msg.accountQuota, t.accountQuota);
            return broadcastSnapshot();
        }
        try {
            if (msg.type === "schedule:upsert") scheduler.upsert(msg.schedule || {});
            else if (msg.type === "schedule:delete") scheduler.remove(msg.scheduleId || msg.id);
            else if (msg.type === "schedule:trigger") await scheduler.runNow(msg.scheduleId || msg.id);
        } catch (err) { safeSend(ws, { type: "schedule:error", error: err.message }); }
    });
    const onClose = () => {
        rejectPendingForSocket(ws);
        if (ws._tabId && tabPool.get(ws._tabId)?.ws === ws) {
            if (reconnectWaiters.has(ws._tabId)) { tabPool.get(ws._tabId).state = "recovering"; broadcastSnapshot(); }
            else tabPool.delete(ws._tabId);
        }
        if (coordinatorSocket === ws) coordinatorSocket = null;
        drainQueue();
    };
    ws.on("close", onClose); ws.on("error", onClose);
}

function handleAgentSocket(ws) {
    ws.missedPongs = 0; ws.on("pong", () => { ws.missedPongs = 0; });
    agentSockets.add(ws); broadcastSnapshot();
    ws.on("message", async (raw) => {
        ws.missedPongs = 0;
        let msg; try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
        if (msg.type !== "agent:rpc" || !msg.id) return;
        try { safeSend(ws, { id: msg.id, type: "agent:reply", ok: true, result: await handleAgentRpc(msg.action, msg.params || {}) }); }
        catch (err) { safeSend(ws, { id: msg.id, type: "agent:reply", ok: false, error: err?.message || String(err) }); }
    });
    const cleanup = () => { agentSockets.delete(ws); broadcastSnapshot(); };
    ws.on("close", cleanup); ws.on("error", cleanup);
}

const scheduler = new BridgeScheduler({
    dispatchCollect: (opts) => runCollectSnapshot({ ...opts, skipSave: true }).then((r) => r.snapshot),
    dispatchPrompt: (opts) => runRawPrompt(opts),
    onStateChange: () => broadcastSnapshot()
});

const heartbeatTimer = setInterval(() => {
    const all = new Set([...agentSockets, ...Array.from(tabPool.values(), (t) => t.ws)]);
    if (coordinatorSocket) all.add(coordinatorSocket);
    for (const sock of all) {
        if (!sock || sock.readyState !== 1) continue;
        if ((sock.missedPongs || 0) >= HEARTBEAT_MAX_MISSES) {
            rejectPendingForSocket(sock, "Browser tab heartbeat timed out.");
            try { sock.terminate(); } catch (e) {}
            continue;
        }
        sock.missedPongs = (sock.missedPongs || 0) + 1;
        try { sock.ping(); } catch (e) {}
    }
}, HEARTBEAT_INTERVAL_MS);
heartbeatTimer.unref?.();

const idleTimer = setInterval(() => {
    if (process.env.BRIDGE_NO_IDLE_EXIT === "1") return;
    const idle = agentSockets.size === 0 && tabPool.size === 0 && (!coordinatorSocket || coordinatorSocket.readyState !== 1) && !scheduler.hasActiveSchedules();
    if (!idle) { idleSince = null; return; }
    if (!idleSince) idleSince = Date.now(); else if (Date.now() - idleSince >= HUB_IDLE_SHUTDOWN_MS) shutdown(0);
}, 60000);
idleTimer.unref?.();

const wss = new WebSocketServer({
    host: BRIDGE_HOST, port: BRIDGE_PORT, maxPayload: 32 * 1024 * 1024,
    verifyClient: (info) => {
        if (String(info.req.headers["x-bridge-role"] || "").toLowerCase() === "agent") {
            const ok = verifyToken(String(info.req.headers["x-bridge-token"] || ""), hubToken);
            if (ok) info.req._bridgeRole = "agent"; return ok;
        }
        const origin = info.origin || info.req.headers.origin || "", ok = isAllowedBrowserOrigin(origin);
        if (ok) { info.req._bridgeRole = "browser"; info.req._bridgeOrigin = origin; } return ok;
    }
});

function shutdown(code = 0) {
    scheduler.stop(); clearInterval(heartbeatTimer); clearInterval(idleTimer);
    for (const w of reconnectWaiters.values()) clearTimeout(w.timer);
    reconnectWaiters.clear();
    for (const s of [...agentSockets, ...Array.from(tabPool.values(), (t) => t.ws)]) { if (s) { try { s.close(); } catch (e) {} } }
    if (coordinatorSocket) { try { coordinatorSocket.close(); } catch (e) {} }
    try { wss.close(); } catch (e) {}
    process.exit(typeof code === "number" ? code : 0);
}
process.on("SIGINT", () => shutdown(0)); process.on("SIGTERM", () => shutdown(0));
wss.on("listening", () => { log(`Hub daemon listening on ${BRIDGE_HOST}:${BRIDGE_PORT}`); scheduler.start(); });
wss.on("connection", (ws, req) => { idleSince = null; if (req._bridgeRole === "agent") handleAgentSocket(ws); else handleBrowserSocket(ws, req._bridgeOrigin || ""); });
wss.on("error", (err) => {
    if (err && err.code === "EADDRINUSE") { log(`Port ${BRIDGE_PORT} already bound; exiting.`); process.exit(0); }
    log(`Hub WebSocketServer error: ${err?.message || err}`); shutdown(1);
});
