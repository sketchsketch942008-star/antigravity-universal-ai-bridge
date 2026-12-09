<div align="center">

<img src="assets/mascot.png" alt="Antigravity Universal AI Bridge mascot" width="380">

# Antigravity Universal AI Bridge (v3.1.0)

**Multi-agent Web AI, Workspace, Page Collector, and Scheduler Bridge for Antigravity IDE.**

> **Community Fork Notice:** This repository is a community fork of [Eyad-Eladawy/antigravity-universal-ai-bridge](https://github.com/Eyad-Eladawy/antigravity-universal-ai-bridge) (upstream `v2.2.1`), introducing the **v3.0.0 multi-tab shared Hub rewrite**. Original concept, mascot, and `v2.x` foundation by **Eyad / [Trignod.ai](https://trignod.ai)** under GPL-3.0.

[![License: GPL v3](https://img.shields.io/badge/license-GPLv3-blue.svg)](LICENSE)
[![CI](https://github.com/sketchsketch942008-star/antigravity-universal-ai-bridge/actions/workflows/ci.yml/badge.svg)](https://github.com/sketchsketch942008-star/antigravity-universal-ai-bridge/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/version-3.1.0-informational.svg)](package.json)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](package.json)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

Gemini · AI Studio · Claude · ChatGPT · Grok · DeepSeek · Google Drive · Gmail

[Upstream Repository](https://github.com/Eyad-Eladawy/antigravity-universal-ai-bridge) · [Setup Guide (PDF)](docs/Setup-Guide.pdf) · [Report an Issue](https://github.com/sketchsketch942008-star/antigravity-universal-ai-bridge/issues/new/choose) · [Contribute](CONTRIBUTING.md)

</div>

---

## Overview

**Antigravity Universal AI Bridge** connects **Antigravity IDE** (verified on `2.38.0`) directly to your already-open, logged-in Web AI browser tabs and Google Workspace tabs over a local loopback WebSocket Hub (`ws://127.0.0.1:4545`).

Instead of relying on external API keys or manual copy-pasting between editor and browser, MCP tool calls from one or more Antigravity IDE sessions route through a shared local Hub daemon to dedicated browser tabs, stream back architectural answers or hydrated media paths, inspect open Workspace tabs in read-only mode, capture arbitrary webpage snapshots, and run scheduled tasks.

### Support This Project / 支持我们

If this open-source fork helps your daily AI workflow, you are welcome to support our continued maintenance by visiting our 16688 shop:
如果这个开源增强版调度桥对你的日常 AI 开发有所帮助，欢迎光临我们的 **16688 官方小店** 购买支持：[https://www.16688.com.cn/shop/S314696](https://www.16688.com.cn/shop/S314696)

## What's new in v3.0.0

Compared with upstream `v2.2.1` (single-process, single-tab), `v3.0.0` re-architects the bridge into a multi-session Hub and expanded MV3 coordinator suite:

| Capability | Upstream v2.2.1 | Fork v3.0.0 |
|---|---|---|
| **Process topology** | Each `bridge.mjs` bound `:4545` directly (port conflict across multiple IDE windows) | Lightweight MCP stdio `bridge.mjs` per IDE window auto-spawns and shares one detached `hub-daemon.mjs` on `127.0.0.1:4545` |
| **Browser tab concurrency** | Single dedicated AI tab at a time | Multi-tab pool with platform priority (`gemini > claude > chatgpt > grok > aistudio > deepseek`), sticky `sessionKey` affinity, FIFO wait queue, heartbeats, and dead-tab failover |
| **Supported AI & Workspace sites** | Gemini, Claude, ChatGPT, DeepSeek | Adds **Grok** (`grok.com`, `x.com`), **Google AI Studio** (`aistudio.google.com`), plus read-only **Google Drive**, **Gmail**, and **Gemini Scheduled Actions** inspection |
| **MCP tool surface** | 1 tool (`consult_gemini_web_pro`) | 5 tools (`consult_gemini_web_pro`, `bridge_pool_status`, `bridge_workspace_action`, `bridge_collect_page`, `bridge_schedule_task`) |
| **Generated media & large prompts** | Text-only extraction | `extractMedia` hydrates generated images in-page and saves files to `~/.gemini/antigravity-bridge-v3/media/` returning `localPath`; prompts `>20k` chars upload automatically as `.txt` attachments |
| **Page collector & scheduler** | Not available | MV3 `background.js` coordinator snapshots any open `http(s)` tab to `snapshots/` (with optional AI pipe), plus persistent task scheduling in `schedules.json` |
| **Security & `GEMINI.md` behavior** | Unauthenticated localhost socket; unconditional `~/.gemini/GEMINI.md` write | Timing-safe 64-hex `hub.token` auth (`x-bridge-token`), strict browser `Origin` allowlist, 30-min idle Hub exit, and opt-in rule injection (`BRIDGE_STRICT_OVERRIDE=1`, off by default) |
| **Account/Quota HUD & Resilience (`v3.1.0`)** | Foreground-only delivery; manual recovery on stuck tabs | Read-only account/tier/quota & rate-limit HUD + `pool_status` telemetry (avoids rate-limited tabs); minimized/background delivery (`autoDiscardable: false`, keepalive port, 60s heartbeat tolerance, `MutationObserver`, unfocused paste/input fallback); staged timeouts (20s delivery / 60s first-token) with auto-reload, auto-reconnect, idempotent dedup, and 2-retry pool failover |

## Architecture

```mermaid
flowchart LR
    IDE1["Antigravity IDE Session A<br/>Agent Chat"] --> B1["MCP Stdio Agent<br/>extension/bridge.mjs"]
    IDE2["Antigravity IDE Session B<br/>Agent Chat"] --> B2["MCP Stdio Agent<br/>extension/bridge.mjs"]
    B1 -- "ws://127.0.0.1:4545<br/>x-bridge-token" --> HUB["Shared Hub Daemon<br/>extension/server/hub-daemon.mjs<br/>TabPool + FIFO Queue + Scheduler"]
    B2 -- "ws://127.0.0.1:4545<br/>x-bridge-token" --> HUB
    HUB <--> COORD["Extension Coordinator SW<br/>extension/background.js<br/>Tab Discovery + Page Collector"]
    HUB <--> POOL["Dedicated Web AI Tabs<br/>providers.js + hud.js + content.js<br/>Gemini / Claude / ChatGPT / Grok / AI Studio / DeepSeek"]
    HUB <--> WORK["Open Workspace Tabs<br/>Read-Only DOM Inspection<br/>Drive / Gmail / Scheduled Actions"]
```

### Context Delta Caching & State Layout

- **Per-Tab + Session Delta Cache**: `context-builder.mjs` tracks MD5 hashes of workspace files per `tab + sessionKey` pair. The initial turn sends full file contents and auto-discovered project docs (`STATE.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `REQUIREMENTS.md`, `.cursorrules`); follow-up turns transmit only modified files.
- **Large Prompt Attachment**: When an assembled prompt exceeds `20,000` characters, the bridge packages the payload as a `.txt` attachment upload rather than pasting raw text into the chat input.
- **Local State Directory (`~/.gemini/antigravity-bridge-v3/`)**:
  - `hub.token` — Random 64-character hex secret shared between `hub-daemon.mjs` and local `bridge.mjs` clients.
  - `schedules.json` — Persisted scheduled tasks and execution history.
  - `snapshots/` — Captured webpage text, link, and media snapshots from `bridge_collect_page`.
  - `media/` — Hydrated images extracted from Web AI responses (`localPath` returned to the IDE; raw base64 stripped from MCP output).

## Supported sites

When `platform` is set to `auto` (default), idle dedicated tabs are selected in priority order: **`gemini > claude > chatgpt > grok > aistudio > deepseek`**.

| Site / Origin | Platform Key | Capabilities |
|---|---|---|
| `https://gemini.google.com/*` | `gemini` | Web AI consultation, `extractMedia` image hydration, `@Workspace` / `drive` / `gmail` extensions, scheduled-actions inspection |
| `https://aistudio.google.com/*` | `aistudio` | Web AI consultation (Google AI Studio) |
| `https://claude.ai/*` | `claude` | Web AI consultation, project & multi-file reasoning |
| `https://chatgpt.com/*`, `https://chat.openai.com/*` | `chatgpt` | Web AI consultation, `extractMedia` image hydration |
| `https://grok.com/*`, `https://x.com/*` | `grok` | Web AI consultation, `extractMedia` image hydration |
| `https://chat.deepseek.com/*` | `deepseek` | Web AI consultation |
| `https://drive.google.com/*` | Workspace (`drive`) | Read-only `list`, `read_open`, and `search_visible` via `bridge_workspace_action` |
| `https://mail.google.com/*` | Workspace (`gmail`) | Read-only `list`, `read_open`, and `search_visible` via `bridge_workspace_action` |
| Any `http://*` or `https://*` tab | Coordinator (`background.js`) | Visible text, link, and media snapshot via `bridge_collect_page` or toolbar icon |

## MCP tools reference

| Tool Name | Key Parameters | Description |
|---|---|---|
| `consult_gemini_web_pro` | **Required:** `projectRoot`, `conversation_history_and_context`, `task`, `filePaths`<br/>**Optional:** `platform` (`auto`\|`gemini`\|`claude`\|`chatgpt`\|`grok`\|`aistudio`\|`deepseek`), `sessionKey`, `extractMedia` (`boolean`), `useExtensions` (`string[]`, e.g. `["drive","gmail","workspace"]`) | Packages workspace context (with MD5 file delta caching) and dispatches the task to a matching dedicated Web AI tab. Supports sticky `sessionKey` affinity, FIFO queuing when tabs are busy, automatic failover on closed tabs, and local image saving (`localPath`) when `extractMedia: true`. |
| `bridge_pool_status` | Optional `platform` filter | Returns live Hub health, dedicated tab pool inventory (platform, state, url, bound session count), coordinator connection status, connected agent count, FIFO queue depth, and scheduler summary. |
| `bridge_workspace_action` | `target` (`drive`\|`gmail`\|`gemini_scheduled`), `action` (`list`\|`read_open`\|`search_visible`), optional `query`, `limit` | Performs read-only DOM inspection on Google Drive, Gmail, or Gemini scheduled-actions tabs that the user already has open and dedicated in the browser. |
| `bridge_collect_page` | Optional `tabId`, `urlPattern`, `selector`, `maxChars`, `pipeToPlatform`, `pipePrompt` | Uses the extension coordinator service worker to snapshot visible text, links, and media from any open `http(s)` tab into `~/.gemini/antigravity-bridge-v3/snapshots/`, and optionally pipes the snapshot with `pipePrompt` into an AI tab. |
| `bridge_schedule_task` | `op` (`list`\|`upsert`\|`remove`\|`run_now`\|`history`), optional `schedule` (object), `scheduleId`, `limit` | Creates, inspects, triggers, or deletes recurring tasks managed by the Hub scheduler and persisted to `schedules.json`. |

## Install

### Requirements

- [Node.js](https://nodejs.org) `18+`
- Google Chrome, Microsoft Edge, or any Chromium MV3 browser
- Antigravity IDE (verified on `2.38.0`)

### 1. Clone and install dependencies

This fork is installed directly from source (no prebuilt release archive is required):

```bash
git clone https://github.com/sketchsketch942008-star/antigravity-universal-ai-bridge.git D:/ai-bridge
cd D:/ai-bridge
npm install
```

### 2. Load the unpacked browser extension

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select `D:/ai-bridge/extension`.
4. Confirm **Antigravity Universal AI Bridge** (`v3.0.0`) is enabled.

### 3. Register the MCP server in Antigravity IDE

Edit `~/.gemini/config/mcp_config.json` (or open **Manage MCPs -> View raw config** in Antigravity) and add the server entry, updating `D:/ai-bridge` to your clone location:

```json
{
  "mcpServers": {
    "gemini-web-pro": {
      "command": "node",
      "args": ["D:/ai-bridge/extension/bridge.mjs"],
      "timeoutSeconds": 900,
      "env": {
        "BRIDGE_STRICT_OVERRIDE": "0"
      }
    }
  }
}
```

Save the configuration and click **Refresh** in **Manage MCP servers**. Setting `"timeoutSeconds": 900` is strongly recommended so long multi-file consultations, queued multi-agent requests, or image generations do not time out prematurely.

## Daily use

1. Open one or more supported AI tabs (`gemini.google.com`, `claude.ai`, `chatgpt.com`, `grok.com`, `aistudio.google.com`, or `chat.deepseek.com`) and make sure you are signed in.
2. Click **Dedicate** on the floating top HUD (`hud.js`) in each tab you want to add to the worker pool. You can also toggle **Auto-connect for this origin**, inspect the live multi-tab pool snapshot, or manage scheduled tasks directly from the HUD drawer.
3. To capture a non-AI webpage on demand, click the extension toolbar icon on any `http(s)` tab to mount the collector HUD, or ask Antigravity to call `bridge_collect_page`.
4. Send prompts normally in Antigravity's Agent chat. Multiple Antigravity windows can run tasks in parallel against your tab pool.

### Floating HUD status indicators

| Indicator | State | Meaning |
|---|---|---|
| **White** | Standby | Extension loaded on a supported site, not currently dedicated to the pool. Click to dedicate this tab. |
| **Green** | Dedicated (Idle) | Authenticated with the Hub on `127.0.0.1:4545` and available to accept tasks. |
| **Blue** | Busy | Actively executing an Antigravity consultation, Workspace inspection, or scheduled job. |
| **Yellow** | Connecting | Waiting for `ws://127.0.0.1:4545`. The Hub daemon starts automatically as soon as Antigravity launches `bridge.mjs`. |

Need to reset file delta history for a conversation? Open a **New Chat** in the dedicated browser tab or pass a new `sessionKey`.

## Environment variables

Configure these in the `"env"` block of `mcp_config.json` or in your shell environment when launching `bridge.mjs` / `hub-daemon.mjs`:

| Variable | Default | Description |
|---|---|---|
| `BRIDGE_PORT` | `4545` | Loopback TCP port (`127.0.0.1`) used by `hub-daemon.mjs` and `bridge.mjs`. |
| `BRIDGE_STRICT_OVERRIDE` | `0` | When `0` (default), `~/.gemini/GEMINI.md` is left untouched and MCP instructions stay on-demand. Set to `1` to auto-inject the strict executor-only rule block into `~/.gemini/GEMINI.md`. |
| `BRIDGE_STATE_DIR` | `~/.gemini/antigravity-bridge-v3` | Directory for `hub.token`, `schedules.json`, `snapshots/`, and `media/`. |
| `BRIDGE_LOG_FILE` | *(unset)* | Optional file path to append diagnostic logs from `bridge.mjs` and `hub-daemon.mjs`. |
| `BRIDGE_NO_WATCHDOG` | `0` | Set to `1` to disable parent-process watchdog polling in `bridge.mjs`. |
| `BRIDGE_NO_IDLE_EXIT` | `0` | Set to `1` to prevent `hub-daemon.mjs` from shutting down automatically after 30 minutes with zero connected clients and zero active schedules. |
| `BRIDGE_DELIVERY_CONFIRM_MS` | `20000` | Max milliseconds to confirm prompt submission before triggering auto-reload recovery. |
| `BRIDGE_FIRST_TOKEN_MS` | `60000` | Max milliseconds to wait for generation start / first token after submission before triggering recovery. |
| `BRIDGE_MAX_RELOAD_RETRIES` | `2` | Maximum automatic tab reloads per stuck tab before failing over to another idle tab in the pool. |
| `BRIDGE_RELOAD_WAIT_MS` | `30000` | Max milliseconds to wait for a reloaded tab to auto-reconnect back into the Hub. |
| `BRIDGE_HEARTBEAT_MS` / `BRIDGE_HEARTBEAT_MISSES` | `20000` / `3` | WebSocket heartbeat interval and consecutive missed pongs allowed (default 60s tolerance for minimized/throttled windows). |

## Troubleshooting

- **Port `4545` already in use (`EADDRINUSE`)**: In `v3.0.0`, multiple `bridge.mjs` instances share one `hub-daemon.mjs` without conflicting. If `EADDRINUSE` occurs, a legacy `v2.x` bridge process or unrelated service is occupying port `4545`. Terminate stale `node` processes (or set `BRIDGE_PORT` to an unused port) and click **Refresh** in *Manage MCP servers*.
- **HUD stays Yellow (`Connecting`)**: Confirm the path to `extension/bridge.mjs` in `~/.gemini/config/mcp_config.json` is exact, ensure `npm install` completed in the repo root, and click **Refresh** in *Manage MCP servers* so Antigravity starts `bridge.mjs` (which spawns the Hub). If you pulled new commits, click **Reload** on `chrome://extensions` and refresh your open AI tabs.
- **After Antigravity IDE updates**: Updating Antigravity restarts its MCP client processes and may leave browser tabs waiting to re-register if the Hub exited during idle timeout. Click **Refresh** in *Manage MCP servers* (or send any MCP call to auto-spawn the Hub), then click the floating HUD on your AI tab to reconnect (enabling per-origin auto-connect automates this). Verify `~/.gemini/config/mcp_config.json` still includes `"timeoutSeconds": 900`.
- **Tool call timeouts on large tasks**: Set `"timeoutSeconds": 900` on the `gemini-web-pro` entry in `~/.gemini/config/mcp_config.json`.

## Privacy & security

- **Local Loopback Only**: The Hub binds exclusively to `127.0.0.1` (`ws://127.0.0.1:4545`). No prompts, workspace files, snapshots, or telemetry are sent to any third-party server beyond the Web AI tabs you explicitly dedicate in your own browser.
- **Agent Token Authentication**: `hub-daemon.mjs` generates a 64-character hex token in `~/.gemini/antigravity-bridge-v3/hub.token` (`0600` permissions where supported) and validates MCP stdio connections via the `x-bridge-token` header using timing-safe comparison (`crypto.timingSafeEqual`).
- **Browser Origin Allowlist**: WebSocket upgrades without an agent token are accepted strictly from allowlisted origins (`gemini.google.com`, `aistudio.google.com`, `claude.ai`, `chatgpt.com`, `chat.openai.com`, `chat.deepseek.com`, `grok.com`, `x.com`, `drive.google.com`, `mail.google.com`, and `chrome-extension://`). Arbitrary websites cannot connect to `ws://127.0.0.1:4545`.
- **Read-Only Workspace & Explicit Opt-In Rules**: Workspace tools only read visible content in tabs you have opened yourself (no OAuth credential harvesting or cookie extraction), and `~/.gemini/GEMINI.md` is never modified unless `BRIDGE_STRICT_OVERRIDE=1` is explicitly enabled.
- To report a security issue, see [SECURITY.md](SECURITY.md).

## Development

Verify JavaScript syntax across all ESM server modules, extension scripts, and `extension/manifest.json`:

```bash
npm run check
```

Run the automated `v3.1.0` integration and unit test suite (`11/11` tests covering Hub token auth, origin filtering, multi-tab pool routing, `sessionKey` affinity, dead-tab failover, media hydration, context delta caching, task scheduling, account/quota rate-limit routing, auto-reload recovery, idempotent dedup, and pool failover):

```bash
npm test
```

## Contributing

Contributions, bug reports, and provider selector updates are welcome. Please run `npm run check` and `npm test` before submitting a pull request, and review [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

Licensed under the [GNU General Public License v3.0 or later (GPL-3.0-or-later)](LICENSE).

- Original project (`v1.x` - `v2.2.1`): Copyright (C) 2026 **Eyad / [Trignod.ai](https://trignod.ai)** — [Eyad-Eladawy/antigravity-universal-ai-bridge](https://github.com/Eyad-Eladawy/antigravity-universal-ai-bridge)
- `v3.0.0` multi-agent Hub, Workspace, Collector, and Scheduler rewrite: Copyright (C) 2026 Community Contributors — [sketchsketch942008-star/antigravity-universal-ai-bridge](https://github.com/sketchsketch942008-star/antigravity-universal-ai-bridge)

You are free to use, study, modify, and redistribute this software under the terms of the [GPL-3.0](LICENSE) license; any distributed derivative work must remain open source under the same license.
