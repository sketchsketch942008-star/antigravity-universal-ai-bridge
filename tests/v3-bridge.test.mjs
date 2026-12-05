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
