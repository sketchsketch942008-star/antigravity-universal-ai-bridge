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

const hubToken = ensureHubToken(), startedAt = Date.now();
const tabPool = new Map(), agentSockets = new Set(), pendingTabCalls = new Map(), waitQueue = [];
let coordinatorSocket = null, idleSince = null;

function safeSend(ws, obj) {
    if (!ws || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
}

function buildPoolSnapshot() {
    const tabs = Array.from(tabPool.values()).filter((t) => t.ws.readyState === 1).map((t) => ({
        tabId: t.tabId, kind: t.kind, platform: t.platform, state: t.state, url: t.url || "",
        title: t.title || t.platform, chatKey: t.chatKey || "", isEmptyChat: Boolean(t.isEmptyChat),
        boundSessionCount: t.boundSessions.size, completedCount: t.completedCount, lastUsedAt: t.lastUsedAt
    }));
    return {
        type: "pool:snapshot",
        poolSummary: {
            tabs, totalTabs: tabs.length,
            idleAiTabs: tabs.filter((t) => t.kind === "ai" && t.state === "idle").length,
            busyAiTabs: tabs.filter((t) => t.kind === "ai" && t.state === "busy").length,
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
        if (!ws || ws.readyState !== 1) return reject(new Error("Target browser tab socket is not connected."));
        const id = crypto.randomUUID();
        const timer = setTimeout(() => {
            pendingTabCalls.delete(id);
            reject(new Error(`Bridge request '${type}' timed out after ${Math.round(timeoutMs / 1000)}s.`));
        }, timeoutMs);
        pendingTabCalls.set(id, { ws, type, resolve, reject, timer });
        if (!safeSend(ws, { id, type, ...payload })) {
            clearTimeout(timer); pendingTabCalls.delete(id);
            reject(new Error("Failed to send message to browser tab."));
        }
    });
}
function rejectPendingForSocket(ws, reason = "Browser tab disconnected before completing the request.") {
    for (const [id, e] of pendingTabCalls.entries()) {
        if (e.ws === ws) { clearTimeout(e.timer); pendingTabCalls.delete(id); e.reject(new Error(reason)); }
    }
}

const matchesAi = (t, plat) => t.kind === "ai" && t.ws?.readyState === 1 && (!plat || plat === "auto" || t.platform === plat);
function countMatchingAi(plat) {
    let n = 0;
    for (const t of tabPool.values()) if (matchesAi(t, plat)) n++;
    return n;
}

function pickIdleTab(plat, sessionKey) {
    const cands = [];
    for (const t of tabPool.values()) if (t.state === "idle" && matchesAi(t, plat)) cands.push(t);
    if (!cands.length) return null;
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

function acquireTab({ platform = "auto", sessionKey = "default", timeoutMs = 940000 } = {}) {
    const plat = String(platform || "auto").trim().toLowerCase() || "auto";
    if (countMatchingAi(plat) === 0) {
        return Promise.reject(new Error(`No dedicated ${plat === "auto" ? "Web AI" : plat} browser tab is connected. Click the Bridge HUD on Gemini, Claude, ChatGPT, Grok, AI Studio, or DeepSeek to dedicate a tab. (Powered by Trignod.ai)`));
    }
    const immediate = pickIdleTab(plat, sessionKey);
    if (immediate) { immediate.state = "busy"; broadcastSnapshot(); return Promise.resolve(immediate); }
    return new Promise((resolve, reject) => {
        const item = { plat, sessionKey, resolve, reject, timer: null };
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
        if (countMatchingAi(w.plat) === 0) {
            clearTimeout(w.timer); waitQueue.splice(i, 1);
            w.reject(new Error(`All dedicated ${w.plat} tabs disconnected while request was queued.`)); continue;
        }
        const tab = pickIdleTab(w.plat, w.sessionKey);
        if (tab) { clearTimeout(w.timer); waitQueue.splice(i, 1); tab.state = "busy"; w.resolve(tab); } else i++;
    }
    broadcastSnapshot();
}
function releaseTab(tab) { if (tab && tabPool.get(tab.tabId) === tab) tab.state = "idle"; drainQueue(); }

async function runRawPrompt({ platform = "auto", prompt = "", sessionKey = "default", extractMedia = false, useExtensions = [] }) {
    const tab = await acquireTab({ platform, sessionKey });
    try {
        const msg = await callSocket(tab.ws, "prompt", { prompt, extractMedia, useExtensions }, 940000);
        if (sessionKey) tab.boundSessions.add(sessionKey);
        tab.completedCount++; tab.lastUsedAt = Date.now(); tab.isEmptyChat = false;
        if (msg.chatKey) tab.chatKey = msg.chatKey;
        return { reply: String(msg.reply ?? ""), media: persistInlineMedia(msg.media), tabId: tab.tabId, platform: tab.platform, chatKey: tab.chatKey };
    } finally { releaseTab(tab); }
}

async function runConsult(params = {}) {
    const sessionKey = String(params.sessionKey || params.projectRoot || "default");
    const tab = await acquireTab({ platform: params.platform || "auto", sessionKey });
    try {
        const chatInfo = await callSocket(tab.ws, "check_session", {}, 15000);
        if (chatInfo.chatKey) tab.chatKey = chatInfo.chatKey;
        if (typeof chatInfo.isEmptyChat === "boolean") tab.isEmptyChat = chatInfo.isEmptyChat;
        const prompt = buildPromptBundle({
            sessionKey: `${tab.tabId}:${sessionKey}`, chatInfo,
            projectRoot: params.projectRoot || "", conversation_history_and_context: params.conversation_history_and_context || "",
            task: params.task || "", filePaths: Array.isArray(params.filePaths) ? params.filePaths : [],
            useExtensions: Array.isArray(params.useExtensions) ? params.useExtensions : [], extractMedia: Boolean(params.extractMedia)
        });
        const msg = await callSocket(tab.ws, "prompt", { prompt, extractMedia: Boolean(params.extractMedia), useExtensions: params.useExtensions }, 940000);
        tab.boundSessions.add(sessionKey); tab.completedCount++; tab.lastUsedAt = Date.now(); tab.isEmptyChat = false;
        return { reply: String(msg.reply ?? ""), media: persistInlineMedia(msg.media), tabId: tab.tabId, platform: tab.platform, chatKey: msg.chatKey || tab.chatKey || "" };
    } finally { releaseTab(tab); }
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
    ws.isAlive = true; ws.on("pong", () => { ws.isAlive = true; });
    if (origin.startsWith("chrome-extension://")) coordinatorSocket = ws;
    else {
        const meta = ORIGIN_TO_PLATFORM[origin] || { platform: "gemini", kind: "ai" }, fid = `tab-${crypto.randomUUID().slice(0, 8)}`;
        ws._tabId = fid;
        tabPool.set(fid, { tabId: fid, ws, kind: meta.kind, platform: meta.platform, url: origin, title: meta.platform, chatKey: origin, isEmptyChat: false, state: "idle", boundSessions: new Set(), completedCount: 0, lastUsedAt: 0, capabilities: {} });
    }
    drainQueue();
    ws.on("message", async (raw) => {
        let msg; try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
        if (msg.id && pendingTabCalls.has(msg.id) && msg.type !== "tab:register" && msg.type !== "tab:status") {
            const e = pendingTabCalls.get(msg.id); clearTimeout(e.timer); pendingTabCalls.delete(msg.id);
            return (msg.error || msg.ok === false) ? e.reject(new Error(msg.error || "Browser tab task failed.")) : e.resolve(msg);
        }
        if (msg.id === undefined && (msg.reply !== undefined || msg.chatKey !== undefined)) {
            for (const [pid, e] of pendingTabCalls.entries()) {
                if (e.ws === ws && ((e.type === "prompt" && msg.reply !== undefined) || (e.type === "check_session" && msg.chatKey !== undefined))) {
                    clearTimeout(e.timer); pendingTabCalls.delete(pid);
                    return msg.error ? e.reject(new Error(msg.error)) : e.resolve(msg);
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
            tabPool.set(nextId, {
                tabId: nextId, ws, kind: msg.kind || ex?.kind || prev?.kind || "ai", platform: msg.platform || ex?.platform || prev?.platform || "gemini",
                url: msg.url || ex?.url || origin, title: msg.title || ex?.title || msg.platform || "Tab", chatKey: msg.chatKey || ex?.chatKey || origin,
                isEmptyChat: msg.isEmptyChat !== undefined ? Boolean(msg.isEmptyChat) : Boolean(ex?.isEmptyChat),
                state: ex?.state === "busy" && ex.ws === ws ? "busy" : "idle", boundSessions: ex?.boundSessions || prev?.boundSessions || new Set(),
                completedCount: ex?.completedCount || prev?.completedCount || 0, lastUsedAt: ex?.lastUsedAt || 0, capabilities: msg.capabilities || {}
            });
            return drainQueue();
        }
        if (msg.type === "tab:status" && ws._tabId && tabPool.has(ws._tabId)) {
            const t = tabPool.get(ws._tabId);
            if (msg.chatKey !== undefined) t.chatKey = msg.chatKey;
            if (msg.title !== undefined) t.title = msg.title;
            if (msg.url !== undefined) t.url = msg.url;
            if (msg.isEmptyChat !== undefined) t.isEmptyChat = Boolean(msg.isEmptyChat);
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
        if (ws._tabId && tabPool.get(ws._tabId)?.ws === ws) tabPool.delete(ws._tabId);
        if (coordinatorSocket === ws) coordinatorSocket = null;
        drainQueue();
    };
    ws.on("close", onClose); ws.on("error", onClose);
}

function handleAgentSocket(ws) {
    ws.isAlive = true; ws.on("pong", () => { ws.isAlive = true; });
    agentSockets.add(ws); broadcastSnapshot();
    ws.on("message", async (raw) => {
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
        if (sock.readyState !== 1) continue;
        if (sock.isAlive === false) { rejectPendingForSocket(sock, "Browser tab heartbeat timed out."); try { sock.terminate(); } catch (e) {} continue; }
        sock.isAlive = false; try { sock.ping(); } catch (e) {}
    }
}, 15000);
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
    for (const s of [...agentSockets, ...Array.from(tabPool.values(), (t) => t.ws)]) { try { s.close(); } catch (e) {} }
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
