import path, { dirname } from "path";
import { fileURLToPath } from "url";
import { spawn } from "child_process";
import crypto from "crypto";
import { WebSocket } from "ws";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
    BRIDGE_HOST,
    BRIDGE_PORT,
    STRICT_OVERRIDE,
    ON_DEMAND_RULE,
    MANDATORY_RULE,
    autoInjectGlobalRule,
    ensureHubToken,
    log
} from "./server/constants.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DAEMON_PATH = path.resolve(__dirname, "server", "hub-daemon.mjs");
const HUB_URL = `ws://${BRIDGE_HOST}:${BRIDGE_PORT}`;

if (STRICT_OVERRIDE) {
    autoInjectGlobalRule();
}

let hubSocket = null;
let connectingPromise = null;
let shuttingDown = false;
let watchdogTimer = null;
const pendingRpcs = new Map();

function spawnHubDaemon() {
    log(`Spawning hub-daemon: ${DAEMON_PATH}`);
    const child = spawn(process.execPath, [DAEMON_PATH], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: process.env
    });
    child.on("error", (err) => log(`Daemon spawn error: ${err.message}`));
    child.unref();
}

function bindRuntimeSocket(ws) {
    ws.on("message", (raw) => {
        let msg;
        try {
            msg = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
        } catch {
            return;
        }
        if (!msg || msg.type !== "agent:reply" || !msg.id) return;
        const entry = pendingRpcs.get(msg.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        pendingRpcs.delete(msg.id);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error ? String(msg.error) : `Hub RPC '${entry.action}' failed`));
    });
    ws.on("error", (err) => log(`Hub WS error: ${err.message}`));
    ws.on("close", (code) => {
        if (hubSocket === ws) hubSocket = null;
        for (const [id, entry] of pendingRpcs.entries()) {
            clearTimeout(entry.timer);
            pendingRpcs.delete(id);
            entry.reject(new Error(`Hub connection closed (code ${code}) during '${entry.action}'`));
        }
    });
}

function connectOnce(hubToken) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(HUB_URL, {
            headers: { "x-bridge-role": "agent", "x-bridge-token": hubToken },
            handshakeTimeout: 2500
        });
        let done = false;
        const finish = (fn) => {
            if (done) return;
            done = true;
            ws.removeAllListeners("open");
            ws.removeAllListeners("error");
            ws.removeAllListeners("close");
            fn();
        };
        ws.once("open", () => finish(() => { bindRuntimeSocket(ws); resolve(ws); }));
        ws.once("error", (err) => finish(() => { try { ws.terminate(); } catch {} reject(err); }));
        ws.once("close", (code) => finish(() => reject(new Error(`Handshake closed (${code})`))));
    });
}

async function ensureHubConnection() {
    if (shuttingDown) throw new Error("Bridge agent is shutting down");
    if (hubSocket && hubSocket.readyState === WebSocket.OPEN) return hubSocket;
    if (connectingPromise) return connectingPromise;

    connectingPromise = (async () => {
        const deadline = Date.now() + 10000;
        let spawned = false;
        let delayMs = 150;
        let lastErr = null;
        while (Date.now() < deadline && !shuttingDown) {
            try {
                const ws = await connectOnce(ensureHubToken());
                hubSocket = ws;
                log("Connected to Hub daemon");
                return ws;
            } catch (err) {
                lastErr = err;
                if (!spawned) {
                    spawned = true;
                    spawnHubDaemon();
                }
                await new Promise((r) => setTimeout(r, delayMs));
                delayMs = Math.min(300, delayMs + 50);
            }
        }
        throw new Error(`Unable to connect to Hub (${HUB_URL}) within 10s: ${lastErr?.message || "timeout"}`);
    })().finally(() => {
        connectingPromise = null;
    });

    return connectingPromise;
}

async function callHubRpc(action, params = {}, timeoutMs = 960000) {
    const ws = await ensureHubConnection();
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pendingRpcs.delete(id);
            reject(new Error(`Hub RPC '${action}' timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        if (typeof timer.unref === "function") timer.unref();
        pendingRpcs.set(id, { action, resolve, reject, timer });
        ws.send(JSON.stringify({ id, type: "agent:rpc", action, params }), (err) => {
            if (err) {
                clearTimeout(timer);
                pendingRpcs.delete(id);
                reject(new Error(`Hub RPC send failed ('${action}'): ${err.message}`));
            }
        });
    });
}

const TOOLS = [
    {
        name: "consult_gemini_web_pro",
        description: "Consult a connected Web AI browser tab (Gemini, Claude, ChatGPT, Grok, AI Studio, or DeepSeek) with workspace file context.",
        inputSchema: {
            type: "object",
            properties: {
                projectRoot: { type: "string", description: "Absolute path of the workspace root directory." },
                conversation_history_and_context: { type: "string", description: "Full project overview on first call; recent delta updates on follow-up calls." },
                task: { type: "string", description: "Specific coding, debugging, or architecture task." },
                filePaths: { type: "array", items: { type: "string" }, description: "Absolute paths of target workspace files." },
                platform: { type: "string", description: "Optional platform override (auto, gemini, claude, chatgpt, grok, aistudio, deepseek)." },
                sessionKey: { type: "string", description: "Optional sticky session key for tab affinity." },
                extractMedia: { type: "boolean", description: "Extract generated media and citations from the reply." },
                useExtensions: { type: "array", items: { type: "string" }, description: "Optional Web AI @extensions to invoke." }
            },
            required: ["projectRoot", "conversation_history_and_context", "task", "filePaths"]
        }
    },
    {
        name: "bridge_pool_status",
        description: "List connected Web AI and Workspace browser tabs, leases, and Hub state.",
        inputSchema: { type: "object", properties: { platform: { type: "string" } } }
    },
    {
        name: "bridge_workspace_action",
        description: "Inspect connected Google Drive, Gmail, or Gemini Scheduled Actions tabs.",
        inputSchema: {
            type: "object",
            properties: {
                target: { type: "string", enum: ["drive", "gmail", "gemini_scheduled"] },
                action: { type: "string", enum: ["list", "read_open", "search_visible"] },
                query: { type: "string" },
                limit: { type: "number" }
            },
            required: ["target", "action"]
        }
    },
    {
        name: "bridge_collect_page",
        description: "Snapshot text/DOM from an open browser tab and optionally pipe it to a Web AI tab.",
        inputSchema: {
            type: "object",
            properties: {
                tabId: { type: "string" },
                urlPattern: { type: "string" },
                selector: { type: "string" },
                maxChars: { type: "number" },
                pipeToPlatform: { type: "string" },
                pipePrompt: { type: "string" }
            }
        }
    },
    {
        name: "bridge_schedule_task",
        description: "Manage persistent Hub scheduled tasks (list, upsert, remove, run_now, history).",
        inputSchema: {
            type: "object",
            properties: {
                op: { type: "string", enum: ["list", "upsert", "remove", "run_now", "history"] },
                schedule: { type: "object" },
                scheduleId: { type: "string" },
                limit: { type: "number" }
            },
            required: ["op"]
        }
    }
];

const server = new Server(
    { name: "gemini-web-pro", version: "3.1.0" },
    { capabilities: { tools: {} }, instructions: STRICT_OVERRIDE ? MANDATORY_RULE : ON_DEMAND_RULE }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: rawArgs } = req.params;
    const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
    try {
        if (name === "consult_gemini_web_pro") {
            const res = await callHubRpc("consult", args, 960000);
            let text = String(res?.reply ?? "");
            if (Array.isArray(res?.media) && res.media.length > 0) {
                text += `\n\n=== ATTACHED MEDIA & CITATIONS ===\n${JSON.stringify(res.media, null, 2)}`;
            }
            return { content: [{ type: "text", text }] };
        }
        const rpcMap = {
            bridge_pool_status: ["pool_status", 15000],
            bridge_workspace_action: ["workspace_query", 35000],
            bridge_collect_page: ["collect_snapshot", 960000],
            bridge_schedule_task: ["schedule_manage", 960000]
        };
        if (rpcMap[name]) {
            const [action, timeout] = rpcMap[name];
            const res = await callHubRpc(action, args, timeout);
            return { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] };
        }
        return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
    } catch (err) {
        return { isError: true, content: [{ type: "text", text: `Bridge Error (${name}): ${err?.message || String(err)}` }] };
    }
});

function isParentAlive(ppid) {
    if (!ppid || ppid <= 1 || process.ppid !== ppid) return false;
    try { process.kill(ppid, 0); return true; } catch (err) { return err?.code === "EPERM"; }
}

function shutdown(reason) {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`Agent exiting (${reason})`);
    if (watchdogTimer) clearInterval(watchdogTimer);
    for (const [id, entry] of pendingRpcs.entries()) {
        clearTimeout(entry.timer);
        pendingRpcs.delete(id);
        entry.reject(new Error(`Agent shutting down (${reason})`));
    }
    if (hubSocket) {
        try { hubSocket.close(1000, "agent-exit"); } catch {}
        hubSocket = null;
    }
    setTimeout(() => process.exit(0), 150).unref();
    Promise.resolve(server.close()).catch(() => {}).finally(() => process.exit(0));
}

const initialPpid = process.ppid;
if (process.env.BRIDGE_NO_WATCHDOG !== "1" && initialPpid > 1) {
    watchdogTimer = setInterval(() => {
        if (!isParentAlive(initialPpid)) shutdown("parent-watchdog");
    }, 5000);
    watchdogTimer.unref();
}

process.stdin.on("close", () => shutdown("stdin-close"));
process.stdin.on("end", () => shutdown("stdin-end"));
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

const transport = new StdioServerTransport();
transport.onclose = () => shutdown("transport-close");
server.connect(transport).catch((err) => {
    log(`Fatal MCP startup error: ${err?.message || String(err)}`);
    process.exit(1);
});
