import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUB_ENTRY = path.resolve(__dirname, "../extension/server/hub-daemon.mjs");
const PORT = 14545;
const HUB_URL = `ws://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForFile(filePath, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      const val = fs.readFileSync(filePath, "utf8").trim();
      if (val) return val;
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${filePath}`);
}

function expectHandshakeFailure(headers) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(HUB_URL, { headers });
    let settled = false;
    const done = (ok, err) => {
      if (settled) return;
      settled = true;
      try { ws.terminate(); } catch {}
      ok ? resolve() : reject(err);
    };
    ws.once("open", () => done(false, new Error("Expected handshake failure, but socket opened")));
    ws.once("unexpected-response", () => done(true));
    ws.once("error", () => done(true));
    ws.once("close", () => done(true));
    setTimeout(() => done(false, new Error("Handshake failure check timed out")), 3000);
  });
}

async function createAgentClient(token, sockets) {
  const ws = new WebSocket(HUB_URL, {
    headers: { "x-bridge-role": "agent", "x-bridge-token": token }
  });
  sockets.push(ws);
  await new Promise((res, rej) => {
    ws.once("open", res);
    ws.once("error", rej);
  });
  const pending = new Map();
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === "agent:reply" && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  return {
    ws,
    rpc(action, params = {}) {
      const id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`RPC timeout: ${action}`));
        }, 10000);
        pending.set(id, {
          resolve: (msg) => { clearTimeout(timer); resolve(msg); }
        });
        ws.send(JSON.stringify({ id, type: "agent:rpc", action, params }));
      });
    }
  };
}

async function createMockTab(cfg, sockets) {
  const ws = new WebSocket(HUB_URL, { headers: { Origin: cfg.origin } });
  sockets.push(ws);
  await new Promise((res, rej) => {
    ws.once("open", res);
    ws.once("error", rej);
  });
  const state = {
    tabId: cfg.tabId,
    chatKey: cfg.chatKey || `${cfg.origin}/c/${cfg.tabId}`,
    isEmptyChat: true,
    failOnPrompt: false
  };
  ws.send(JSON.stringify({
    type: "tab:register",
    tabId: cfg.tabId,
    kind: cfg.kind,
    platform: cfg.platform,
    url: cfg.url || state.chatKey,
    title: cfg.title || cfg.tabId,
    chatKey: state.chatKey,
    isEmptyChat: state.isEmptyChat
  }));
  ws.on("message", async (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === "check_session") {
      ws.send(JSON.stringify({
        type: "tab:result", id: msg.id, tabId: cfg.tabId, ok: true,
        isEmptyChat: state.isEmptyChat, chatKey: state.chatKey,
        title: cfg.title || cfg.tabId, url: cfg.url || state.chatKey
      }));
    } else if (msg.type === "prompt") {
      if (state.failOnPrompt) {
        await sleep(80);
        ws.terminate();
        return;
      }
      await sleep(cfg.delayMs ?? 250);
      state.isEmptyChat = false;
      const mediaItem = { type: "image", url: `https://cdn.example/${cfg.tabId}.png`, alt: "out", title: cfg.tabId };
      if (msg.extractMedia) {
        mediaItem.dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
      }
      ws.send(JSON.stringify({
        type: "tab:result", id: msg.id, tabId: cfg.tabId, ok: true,
        reply: `[${cfg.tabId}] ${msg.prompt}`,
        media: [mediaItem],
        chatKey: state.chatKey, isEmptyChat: false
      }));
    } else if (msg.type === "workspace_action") {
      ws.send(JSON.stringify({
        type: "tab:result", id: msg.id, tabId: cfg.tabId, ok: true,
        workspaceData: { ok: true, provider: cfg.platform, action: msg.action || "list", items: [{ id: "doc-1", title: "Roadmap.md" }] }
      }));
    } else if (msg.type === "collect_dom") {
      ws.send(JSON.stringify({
        type: "tab:result", id: msg.id, tabId: cfg.tabId, ok: true,
        url: "https://example.com/article", title: "Example Article",
        content: "Captured visible DOM text for snapshot verification.",
        links: [{ url: "https://example.com/ref", text: "Ref" }], media: []
      }));
    }
  });
  return { ws, state };
}

async function run() {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ag-bridge-v3-test-"));
  const env = { ...process.env, BRIDGE_PORT: String(PORT), BRIDGE_STATE_DIR: stateDir, BRIDGE_NO_IDLE_EXIT: "1" };
  const procs = [];
  const sockets = [];

  try {
    // 1. Zero-conflict Hub election
    const p1 = spawn(process.execPath, [HUB_ENTRY], { env, stdio: "ignore", windowsHide: true });
    const p2 = spawn(process.execPath, [HUB_ENTRY], { env, stdio: "ignore", windowsHide: true });
    procs.push(p1, p2);
    const exitInfo = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Second hub did not exit during election")), 6000);
      const onExit = (proc, label) => (code) => { clearTimeout(timer); resolve({ proc, label, code }); };
      p1.once("exit", onExit(p1, "p1"));
      p2.once("exit", onExit(p2, "p2"));
    });
    assert.equal(exitInfo.code, 0, `Expected losing Hub (${exitInfo.label}) to exit with code 0`);
    const survivor = exitInfo.proc === p1 ? p2 : p1;
    assert.equal(survivor.exitCode, null, "Expected winning Hub to stay running");
    const hubToken = await waitForFile(path.join(stateDir, "hub.token"));
    assert.ok(hubToken.length >= 16, "Expected non-empty hub.token");
    console.log("PASS 1: Zero-conflict Hub election and hub.token creation");

    // 2. Security guard
    await expectHandshakeFailure({ Origin: "https://evil.example" });
    await expectHandshakeFailure({ "x-bridge-role": "agent", "x-bridge-token": "wrong-token" });
    console.log("PASS 2: Origin allowlist and agent token security guard");

    // 3. Multi-tab parallel multi-agent dispatch
    const tabGem = await createMockTab({ tabId: "tab-gem", kind: "ai", platform: "gemini", origin: "https://gemini.google.com" }, sockets);
    const tabGrok = await createMockTab({ tabId: "tab-grok", kind: "ai", platform: "grok", origin: "https://grok.com" }, sockets);
    const agent1 = await createAgentClient(hubToken, sockets);
    const agent2 = await createAgentClient(hubToken, sockets);
    await sleep(100);

    const t0 = Date.now();
    const [r1, r2] = await Promise.all([
      agent1.rpc("consult", { projectRoot: stateDir, conversation_history_and_context: "init", task: "Alpha prompt", platform: "auto", filePaths: [], sessionKey: "sess-alpha" }),
      agent2.rpc("consult", { projectRoot: stateDir, conversation_history_and_context: "init", task: "Beta prompt", platform: "auto", filePaths: [], sessionKey: "sess-beta" })
    ]);
    const elapsed = Date.now() - t0;
    assert.equal(r1.ok, true, r1.error);
    assert.equal(r2.ok, true, r2.error);
    assert.ok(elapsed < 450, `Expected parallel execution < 450ms, got ${elapsed}ms`);
    assert.notEqual(r1.result.tabId, r2.result.tabId, "Expected dispatch across 2 distinct AI tabs");
    assert.ok(Array.isArray(r1.result.media) && r1.result.media.length === 1);
    assert.ok(Array.isArray(r2.result.media) && r2.result.media.length === 1);
    console.log(`PASS 3: Multi-tab parallel dispatch (${elapsed}ms) with media`);

    // 4. FIFO queueing and session affinity
    const qResults = await Promise.all([
      agent1.rpc("consult", { projectRoot: stateDir, conversation_history_and_context: "delta", task: "Q1", platform: "auto", filePaths: [], sessionKey: "q1" }),
      agent2.rpc("consult", { projectRoot: stateDir, conversation_history_and_context: "delta", task: "Q2", platform: "auto", filePaths: [], sessionKey: "q2" }),
      agent1.rpc("consult", { projectRoot: stateDir, conversation_history_and_context: "delta", task: "Q3", platform: "auto", filePaths: [], sessionKey: "q3" })
    ]);
    for (const qr of qResults) assert.equal(qr.ok, true, qr.error);
    const affRes = await agent1.rpc("consult", { projectRoot: stateDir, conversation_history_and_context: "delta", task: "Follow-up", platform: "auto", filePaths: [], sessionKey: "sess-alpha" });
    assert.equal(affRes.ok, true, affRes.error);
    assert.equal(affRes.result.tabId, r1.result.tabId, "Expected sessionKey to route back to same tabId");
    console.log("PASS 4: FIFO queueing and session affinity");

    // 5. Dead-tab failover
    tabGrok.state.failOnPrompt = true;
    const tFail = Date.now();
    const failRes = await agent2.rpc("consult", { projectRoot: stateDir, conversation_history_and_context: "delta", task: "Crash mid-flight", platform: "grok", filePaths: [] });
    assert.equal(failRes.ok, false, "Expected agent RPC to reject when tab disconnects mid-flight");
    assert.ok(Date.now() - tFail < 2000, "Expected prompt failure on dead tab");
    await sleep(100);
    const poolRes = await agent1.rpc("pool_status", {});
    assert.equal(poolRes.ok, true);
    const totalTabs = poolRes.result.totalTabs ?? (poolRes.result.tabs ? poolRes.result.tabs.length : -1);
    assert.equal(totalTabs, 1, `Expected totalTabs to decrement to 1, got ${totalTabs}`);
    console.log("PASS 5: Dead-tab failover and pool_status decrement");

    // 6. Workspace, Collector & Scheduler pipeline
    await createMockTab({ tabId: "tab-drive", kind: "workspace", platform: "drive", origin: "https://drive.google.com" }, sockets);
    await createMockTab({ tabId: "ext-coordinator", kind: "extension_coordinator", platform: "extension", origin: "chrome-extension://testext" }, sockets);
    await sleep(100);

    const wsRes = await agent1.rpc("workspace_query", { target: "drive", action: "list", query: "", limit: 10 });
    assert.equal(wsRes.ok, true, wsRes.error);
    assert.ok(wsRes.result.items?.length === 1 || wsRes.result.workspaceData?.items?.length === 1);

    const snapRes = await agent1.rpc("collect_snapshot", { urlPattern: "example.com", pipePrompt: "Summarize" });
    assert.equal(snapRes.ok, true, snapRes.error);
    assert.ok(snapRes.result.snapshotPath && fs.existsSync(snapRes.result.snapshotPath), "Expected snapshotPath on disk");
    assert.ok(String(snapRes.result.aiReply || "").includes(tabGem.state.tabId), "Expected aiReply from remaining AI tab");

    const up = await agent1.rpc("schedule_manage", {
      op: "upsert",
      schedule: { id: "sched-1", name: "Test Job", intervalMinutes: 60, promptTemplate: "Ping", enabled: true }
    });
    assert.equal(up.ok, true, up.error);
    const ls = await agent1.rpc("schedule_manage", { op: "list" });
    assert.equal(ls.ok, true, ls.error);
    assert.ok((ls.result.schedules || ls.result || []).some((s) => s.id === "sched-1"));
    const rn = await agent1.rpc("schedule_manage", { op: "run_now", scheduleId: "sched-1" });
    assert.equal(rn.ok, true, rn.error);
    const hi = await agent1.rpc("schedule_manage", { op: "history", limit: 10 });
    assert.equal(hi.ok, true, hi.error);
    assert.ok(Array.isArray(hi.result.history) && hi.result.history.length >= 1, "Expected scheduler history entry");
    const rm = await agent1.rpc("schedule_manage", { op: "remove", scheduleId: "sched-1" });
    assert.equal(rm.ok, true, rm.error);
    console.log("PASS 6: Workspace, Collector snapshot+pipe, and Scheduler pipeline");

    // 7. Inline base64 media persistence & stripping
    const mediaRes = await agent1.rpc("consult", {
      projectRoot: stateDir,
      conversation_history_and_context: "media test",
      task: "Generate image",
      platform: "auto",
      filePaths: [],
      sessionKey: "sess-media",
      extractMedia: true
    });
    assert.equal(mediaRes.ok, true, mediaRes.error);
    assert.ok(Array.isArray(mediaRes.result.media) && mediaRes.result.media.length === 1, "Expected 1 media item");
    const mediaItem = mediaRes.result.media[0];
    assert.equal(mediaItem.dataUrl, undefined, "Expected dataUrl stripped from MCP return");
    assert.equal(mediaItem.mimeType, "image/png");
    assert.ok(mediaItem.localPath && mediaItem.localPath.startsWith(path.join(stateDir, "media")), `Unexpected localPath: ${mediaItem.localPath}`);
    assert.ok(fs.existsSync(mediaItem.localPath), "Expected persisted media file on disk");
    assert.equal(fs.readFileSync(mediaItem.localPath).length, mediaItem.bytes);
    console.log("PASS 7: Inline base64 media persisted to disk and stripped from reply");

    const trackV31Socket = (w) => {
        if (Array.isArray(sockets)) sockets.push(w);
        else if (sockets && typeof sockets.add === "function") sockets.add(w);
        return w;
    };
    const mockRegistry = new Map();
    const connectV31Tab = (spec) => {
        const state = { ws: null, reloads: 0, spec };
        mockRegistry.set(spec.tabId, state);
        const bindOnce = (isReload) => new Promise((resolve, reject) => {
            const w = trackV31Socket(new WebSocket(HUB_URL, { origin: spec.origin, headers: { origin: spec.origin } }));
            state.ws = w;
            let settled = false;
            const finish = () => { if (!settled) { settled = true; resolve(state); } };
            w.once("error", (err) => { if (!settled) { settled = true; reject(err); } });
            w.on("open", () => {
                w.send(JSON.stringify({
                    type: "tab:register",
                    tabId: spec.tabId,
                    kind: "ai",
                    platform: spec.platform,
                    url: spec.url,
                    title: spec.tabId,
                    chatKey: spec.url,
                    isEmptyChat: isReload ? false : Boolean(spec.isEmptyChat),
                    chromeTabId: spec.chromeTabId,
                    accountQuota: spec.accountQuota || null
                }));
                setTimeout(finish, 60);
            });
            w.on("message", (raw) => {
                let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
                if (msg.type === "pool:snapshot") {
                    if ((msg.poolSummary?.tabs || []).some((t) => t.tabId === spec.tabId)) finish();
                    return;
                }
                if (spec.onMessage) spec.onMessage(msg, w, state);
            });
        });
        state.rebind = async () => {
            if (state.ws && state.ws.readyState === 1) {
                try { state.ws.close(); } catch {}
            }
            await sleep(50);
            state.reloads += 1;
            await bindOnce(true);
        };
        return bindOnce(false);
    };

    // --- PASS 8: Account & Quota telemetry + rate-limit avoidance routing ---
    (tabGem.ws || tabGem).send(JSON.stringify({
        type: "tab:status",
        chromeTabId: 101,
        accountQuota: { account: "a@example.com", tier: "Pro", remainingText: "0 credits", rateLimited: true, todayCalls: 12 }
    }));
    await connectV31Tab({
        tabId: "tab-gem-healthy",
        platform: "gemini",
        origin: "https://gemini.google.com",
        url: "https://gemini.google.com/app/healthy",
        chromeTabId: 102,
        isEmptyChat: true,
        accountQuota: { account: "b@example.com", tier: "Ultra", remainingText: "900 credits", rateLimited: false, todayCalls: 2 },
        onMessage: (msg, w) => {
            if (msg.type === "check_session") {
                w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-gem-healthy", ok: true, isEmptyChat: true, chatKey: "https://gemini.google.com/app/healthy", chromeTabId: 102 }));
            } else if (msg.type === "prompt") {
                w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-gem-healthy", ok: true, reply: "Healthy tab selected", media: [], chatKey: "https://gemini.google.com/app/healthy", isEmptyChat: false, chromeTabId: 102 }));
            }
        }
    });
    await sleep(50);
    const ps8 = await agent1.rpc("pool_status", { platform: "gemini" });
    assert.equal(ps8.ok, true);
    const gemLimited = ps8.result.tabs.find((t) => t.chromeTabId === 101);
    const gemHealthy = ps8.result.tabs.find((t) => t.tabId === "tab-gem-healthy");
    assert.ok(gemLimited && gemLimited.accountQuota?.rateLimited === true && gemLimited.accountQuota?.account === "a@example.com");
    assert.ok(gemHealthy && gemHealthy.chromeTabId === 102 && gemHealthy.accountQuota?.tier === "Ultra" && gemHealthy.accountQuota?.rateLimited === false);
    const c8 = await agent1.rpc("consult", {
        projectRoot: stateDir, conversation_history_and_context: "q", task: "Pick healthy tab",
        platform: "gemini", filePaths: [], sessionKey: "sess-quota-route"
    });
    assert.equal(c8.ok, true);
    assert.equal(c8.result.tabId, "tab-gem-healthy");
    console.log("PASS 8: Account & quota telemetry + rate-limit avoidance routing");

    // --- PASS 9: Delivery timeout -> Coordinator reload_tab -> Auto-reconnect -> Redelivery ---
    const reloadCalls = [];
    await new Promise((resolve, reject) => {
        const coordOrigin = "chrome-extension://testext-v31";
        const cws = trackV31Socket(new WebSocket(HUB_URL, { origin: coordOrigin, headers: { origin: coordOrigin } }));
        let ready = false;
        const done = () => { if (!ready) { ready = true; resolve(cws); } };
        cws.once("error", reject);
        cws.on("open", () => {
            cws.send(JSON.stringify({ type: "tab:register", tabId: "ext-coordinator", kind: "extension_coordinator", platform: "extension", title: "Test Coordinator v3.1", url: `${coordOrigin}/bg` }));
            setTimeout(done, 60);
        });
        cws.on("message", (raw) => {
            let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
            if (msg.type === "pool:snapshot" && msg.poolSummary?.coordinatorConnected) { done(); return; }
            if (msg.type === "wake_tab" && msg.id) {
                cws.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "ext-coordinator", ok: true }));
            } else if (msg.type === "reload_tab") {
                reloadCalls.push(msg.tabId);
                cws.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "ext-coordinator", ok: true, reloaded: true, chromeTabId: msg.chromeTabId }));
                const target = mockRegistry.get(msg.tabId);
                if (target) target.rebind().catch(() => {});
            }
        });
    });

    let stuckAttempt = 0;
    await connectV31Tab({
        tabId: "tab-stuck", platform: "claude", origin: "https://claude.ai", url: "https://claude.ai/chat/stuck", chromeTabId: 201, isEmptyChat: true,
        onMessage: (msg, w) => {
            if (msg.type === "check_session") {
                w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-stuck", ok: true, isEmptyChat: stuckAttempt === 0, chatKey: "https://claude.ai/chat/stuck", hasPrompt: false, streaming: false, chromeTabId: 201 }));
            } else if (msg.type === "prompt") {
                stuckAttempt += 1;
                if (stuckAttempt === 1) w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-stuck", ok: false, error: "Prompt delivery not confirmed", errorCode: "DELIVERY_TIMEOUT", chromeTabId: 201 }));
                else w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-stuck", ok: true, reply: "Recovered reply on tab-stuck", media: [], chatKey: "https://claude.ai/chat/stuck", isEmptyChat: false, chromeTabId: 201 }));
            }
        }
    });
    const c9 = await agent1.rpc("consult", {
        projectRoot: stateDir, conversation_history_and_context: "r", task: "Stuck prompt test task 001",
        platform: "claude", filePaths: [], sessionKey: "sess-reload-1"
    });
    assert.equal(c9.ok, true);
    assert.equal(c9.result.tabId, "tab-stuck");
    assert.equal(c9.result.recovered, true);
    assert.equal(c9.result.reply, "Recovered reply on tab-stuck");
    assert.equal(reloadCalls.filter((x) => x === "tab-stuck").length, 1);
    console.log("PASS 9: Delivery timeout -> reload_tab -> reconnect -> redelivery");

    // --- PASS 10: Idempotent Dedup after Reload (no double-submission) ---
    let dedupPromptCalls = 0;
    await connectV31Tab({
        tabId: "tab-dedup", platform: "deepseek", origin: "https://chat.deepseek.com", url: "https://chat.deepseek.com/c/dedup", chromeTabId: 301, isEmptyChat: true,
        onMessage: (msg, w, st) => {
            if (msg.type === "check_session") {
                const doneAfterReload = st.reloads > 0 && Boolean(msg.promptFingerprint);
                w.send(JSON.stringify({
                    type: "tab:result", id: msg.id, tabId: "tab-dedup", ok: true, isEmptyChat: !doneAfterReload,
                    chatKey: "https://chat.deepseek.com/c/dedup", hasPrompt: doneAfterReload, streaming: false,
                    lastReply: doneAfterReload ? "Already finished after reload" : undefined, chromeTabId: 301
                }));
            } else if (msg.type === "prompt") {
                dedupPromptCalls += 1;
                w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-dedup", ok: false, error: "First token timeout", errorCode: "FIRST_TOKEN_TIMEOUT", chromeTabId: 301 }));
            }
        }
    });
    const c10 = await agent1.rpc("consult", {
        projectRoot: stateDir, conversation_history_and_context: "d", task: "Idempotent dedup check after reload 002",
        platform: "deepseek", filePaths: [], sessionKey: "sess-dedup-1"
    });
    assert.equal(c10.ok, true);
    assert.equal(c10.result.tabId, "tab-dedup");
    assert.equal(c10.result.recovered, true);
    assert.equal(c10.result.reply, "Already finished after reload");
    assert.equal(dedupPromptCalls, 1);
    console.log("PASS 10: Idempotent dedup after reload (no double-submission)");

    // --- PASS 11: Max Reload Retries Exhausted (2) -> Automatic Failover to Another Idle Tab ---
    await connectV31Tab({
        tabId: "tab-broken", platform: "chatgpt", origin: "https://chatgpt.com", url: "https://chatgpt.com/c/broken", chromeTabId: 401, isEmptyChat: true,
        onMessage: (msg, w) => {
            if (msg.type === "check_session") w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-broken", ok: true, isEmptyChat: true, chatKey: "https://chatgpt.com/c/broken", hasPrompt: false, streaming: false, chromeTabId: 401 }));
            else if (msg.type === "prompt") w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-broken", ok: false, error: "Composer wedged", errorCode: "DELIVERY_TIMEOUT", chromeTabId: 401 }));
        }
    });
    await connectV31Tab({
        tabId: "tab-backup", platform: "chatgpt", origin: "https://chatgpt.com", url: "https://chatgpt.com/c/backup", chromeTabId: 402, isEmptyChat: false,
        onMessage: (msg, w) => {
            if (msg.type === "check_session") w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-backup", ok: true, isEmptyChat: false, chatKey: "https://chatgpt.com/c/backup", hasPrompt: false, streaming: false, chromeTabId: 402 }));
            else if (msg.type === "prompt") w.send(JSON.stringify({ type: "tab:result", id: msg.id, tabId: "tab-backup", ok: true, reply: "Backup tab handled it", media: [], chatKey: "https://chatgpt.com/c/backup", isEmptyChat: false, chromeTabId: 402 }));
        }
    });
    const c11 = await agent1.rpc("consult", {
        projectRoot: stateDir, conversation_history_and_context: "f", task: "Failover after two reload retries 003",
        platform: "chatgpt", filePaths: [], sessionKey: "sess-failover-1"
    });
    assert.equal(c11.ok, true);
    assert.equal(c11.result.tabId, "tab-backup");
    assert.equal(c11.result.reply, "Backup tab handled it");
    assert.equal(reloadCalls.filter((x) => x === "tab-broken").length, 2);
    console.log("PASS 11: Max reload retries (2) -> automatic failover to backup tab");

    console.log("ALL TESTS PASSED");
  } finally {
    for (const s of sockets) {
      try { s.terminate(); } catch {}
    }
    for (const p of procs) {
      if (p && p.exitCode === null) {
        try { p.kill("SIGTERM"); } catch {}
      }
    }
    await sleep(150);
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
