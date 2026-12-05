import fs from "fs";
import path from "path";
import crypto from "crypto";
import { BRIDGE_STATE_DIR, SCHEDULES_FILE, SNAPSHOTS_DIR, log } from "./constants.mjs";

const MAX_HISTORY = 50;
const TICK_INTERVAL_MS = 15000;

export class BridgeScheduler {
    constructor({ dispatchCollect, dispatchPrompt, onStateChange } = {}) {
        this.dispatchCollect = typeof dispatchCollect === "function" ? dispatchCollect : null;
        this.dispatchPrompt = typeof dispatchPrompt === "function" ? dispatchPrompt : null;
        this.onStateChange = typeof onStateChange === "function" ? onStateChange : null;
        this.schedules = [];
        this.history = [];
        this.runningIds = new Set();
        this.tickTimer = null;
        this._ensureDirs();
        this._load();
    }

    _ensureDirs() {
        fs.mkdirSync(BRIDGE_STATE_DIR, { recursive: true, mode: 0o700 });
        fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true, mode: 0o700 });
    }

    _load() {
        if (!fs.existsSync(SCHEDULES_FILE)) return;
        try {
            const parsed = JSON.parse(fs.readFileSync(SCHEDULES_FILE, "utf8"));
            if (Array.isArray(parsed?.schedules)) this.schedules = parsed.schedules;
            if (Array.isArray(parsed?.history)) this.history = parsed.history.slice(0, MAX_HISTORY);
        } catch (err) {
            log(`Scheduler failed to load state: ${err.message}`);
        }
    }

    _save() {
        this._ensureDirs();
        if (this.history.length > MAX_HISTORY) this.history = this.history.slice(0, MAX_HISTORY);
        const payload = JSON.stringify({ schedules: this.schedules, history: this.history }, null, 2);
        const tmpFile = `${SCHEDULES_FILE}.${process.pid}.tmp`;
        try {
            fs.writeFileSync(tmpFile, payload, { encoding: "utf8", mode: 0o600 });
            fs.renameSync(tmpFile, SCHEDULES_FILE);
        } catch (err) {
            try {
                fs.writeFileSync(SCHEDULES_FILE, payload, { encoding: "utf8", mode: 0o600 });
                if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
            } catch (innerErr) {
                log(`Scheduler failed to save state: ${innerErr.message}`);
            }
        }
    }

    _notify() {
        if (!this.onStateChange) return;
        try { this.onStateChange(this.getPublicSummary()); } catch (e) {}
    }

    start() {
        if (this.tickTimer) return;
        this.tickTimer = setInterval(() => {
            this._tick().catch((err) => log(`Scheduler tick error: ${err.message}`));
        }, TICK_INTERVAL_MS);
        if (this.tickTimer.unref) this.tickTimer.unref();
    }

    stop() {
        if (!this.tickTimer) return;
        clearInterval(this.tickTimer);
        this.tickTimer = null;
    }

    async _tick() {
        const now = Date.now();
        for (const schedule of this.schedules) {
            if (!schedule.enabled || this.runningIds.has(schedule.id)) continue;
            const intervalMs = Math.max(1, Number(schedule.intervalMinutes) || 15) * 60000;
            if (!schedule.lastRunAt || (now - Number(schedule.lastRunAt) >= intervalMs)) {
                this._executeSchedule(schedule).catch((err) => log(`Scheduled run failed (${schedule.id}): ${err.message}`));
            }
        }
    }

    list() {
        return this.schedules.map((s) => ({ ...s }));
    }

    upsert(input = {}) {
        if (!input || typeof input !== "object") throw new Error("Schedule configuration object is required.");
        const id = String(input.id || "").trim() || crypto.randomUUID();
        const existingIdx = this.schedules.findIndex((s) => s.id === id);
        const prev = existingIdx >= 0 ? this.schedules[existingIdx] : null;
        const name = String(input.name ?? prev?.name ?? "").trim();
        if (!name) throw new Error("Schedule 'name' is required.");

        const intervalMinutes = Math.max(1, Math.round(Number(input.intervalMinutes ?? prev?.intervalMinutes) || 15));
        const record = {
            id,
            name,
            intervalMinutes,
            enabled: input.enabled !== undefined ? Boolean(input.enabled) : (prev ? Boolean(prev.enabled) : true),
            collectEnabled: input.collectEnabled !== undefined ? Boolean(input.collectEnabled) : (prev?.collectEnabled ?? true),
            sourceUrlPattern: String(input.sourceUrlPattern ?? prev?.sourceUrlPattern ?? "").trim(),
            collectSelector: String(input.collectSelector ?? prev?.collectSelector ?? "").trim(),
            maxChars: Math.min(200000, Math.max(500, Number(input.maxChars ?? prev?.maxChars) || 12000)),
            targetPlatform: String(input.targetPlatform ?? prev?.targetPlatform ?? "auto").trim().toLowerCase() || "auto",
            promptTemplate: String(input.promptTemplate ?? prev?.promptTemplate ?? "").trim(),
            createdAt: prev?.createdAt || Date.now(),
            updatedAt: Date.now(),
            lastRunAt: prev?.lastRunAt || null,
            lastStatus: prev?.lastStatus || "never",
            lastError: prev?.lastError || null
        };

        if (existingIdx >= 0) this.schedules[existingIdx] = record;
        else this.schedules.push(record);
        this._save();
        this._notify();
        return { ...record };
    }

    remove(id) {
        const targetId = String(id || "").trim();
        const before = this.schedules.length;
        this.schedules = this.schedules.filter((s) => s.id !== targetId);
        const removed = this.schedules.length !== before;
        if (removed) {
            this._save();
            this._notify();
        }
        return { removed, id: targetId };
    }

    async runNow(id) {
        const targetId = String(id || "").trim();
        const schedule = this.schedules.find((s) => s.id === targetId);
        if (!schedule) throw new Error(`Schedule not found: ${targetId}`);
        if (this.runningIds.has(targetId)) throw new Error(`Schedule '${schedule.name}' is already running.`);
        return this._executeSchedule(schedule);
    }

    getHistory(limit = 20) {
        const cap = Math.max(1, Math.min(MAX_HISTORY, Number(limit) || 20));
        return this.history.slice(0, cap).map((r) => ({ ...r }));
    }

    saveSnapshot(snapshotObj = {}) {
        this._ensureDirs();
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const fileName = `snapshot-${stamp}-${crypto.randomBytes(3).toString("hex")}.json`;
        const snapshotPath = path.join(SNAPSHOTS_DIR, fileName);
        fs.writeFileSync(snapshotPath, JSON.stringify({ savedAt: new Date().toISOString(), ...snapshotObj }, null, 2), { encoding: "utf8", mode: 0o600 });
        return { snapshotPath, fileName };
    }

    hasActiveSchedules() {
        return this.schedules.some((s) => s.enabled === true);
    }

    getPublicSummary() {
        return { schedules: this.list(), runningIds: Array.from(this.runningIds), lastHistory: this.getHistory(10) };
    }

    async _executeSchedule(schedule) {
        this.runningIds.add(schedule.id);
        const startedAt = Date.now();
        this._notify();

        let snapshotPath = null;
        let aiReply = null;
        let errorMsg = null;
        let ok = true;

        try {
            let collected = { content: "", url: "", title: "" };
            if (schedule.collectEnabled !== false && this.dispatchCollect) {
                const raw = await this.dispatchCollect({
                    urlPattern: schedule.sourceUrlPattern || "",
                    selector: schedule.collectSelector || "",
                    maxChars: schedule.maxChars || 12000
                });
                collected = {
                    content: String(raw?.content ?? raw?.text ?? ""),
                    url: String(raw?.url ?? ""),
                    title: String(raw?.title ?? ""),
                    links: Array.isArray(raw?.links) ? raw.links : [],
                    media: Array.isArray(raw?.media) ? raw.media : []
                };
                snapshotPath = this.saveSnapshot({ scheduleId: schedule.id, scheduleName: schedule.name, ...collected }).snapshotPath;
            }

            if (schedule.promptTemplate) {
                if (!this.dispatchPrompt) throw new Error("Prompt dispatcher is not configured on Hub.");
                const vars = { content: collected.content, url: collected.url, title: collected.title, timestamp: new Date(startedAt).toISOString() };
                let prompt = schedule.promptTemplate.replace(/\{\{\s*(content|url|title|timestamp)\s*\}\}/g, (_, k) => vars[k] ?? "");
                if (collected.content && !/\{\{\s*content\s*\}\}/.test(schedule.promptTemplate)) {
                    prompt += `\n\n--- Collected Snapshot (${vars.title || vars.url || "Browser Tab"}) ---\n${collected.content}`;
                }
                const res = await this.dispatchPrompt({ platform: schedule.targetPlatform || "auto", prompt, sessionKey: `schedule:${schedule.id}` });
                aiReply = String(res?.reply ?? res ?? "");
            }
        } catch (err) {
            ok = false;
            errorMsg = err?.message || String(err);
        } finally {
            this.runningIds.delete(schedule.id);
        }

        const finishedAt = Date.now();
        schedule.lastRunAt = finishedAt;
        schedule.lastStatus = ok ? "ok" : "error";
        schedule.lastError = errorMsg;

        const runRecord = {
            runId: crypto.randomUUID(),
            scheduleId: schedule.id,
            scheduleName: schedule.name,
            ok,
            snapshotPath,
            aiReplySnippet: aiReply ? aiReply.slice(0, 600) : null,
            aiReply,
            error: errorMsg,
            startedAt,
            finishedAt,
            durationMs: finishedAt - startedAt
        };
        this.history.unshift(runRecord);
        this._save();
        this._notify();
        return runRecord;
    }
}
