import fs from "fs";
import path from "path";
import crypto from "crypto";

const sessions = new Map();

const ROOT_CONTEXT_FILES = [
    "STATE.md", "ARCHITECTURE.md", "ROADMAP.md", "REQUIREMENTS.md",
    "DECISIONS.md", "SPEC.md", "TODO.md", "JOURNAL.md",
    "GEMINI.md", "CLAUDE.md", "AGENTS.md", ".cursorrules", "package.json"
];

const CONTEXT_DIRS = [".gemini", ".claude", ".agents", ".agent", ".gsd"];

const EXTENSION_MENTIONS = Object.freeze({
    drive: "@Google Drive",
    gmail: "@Gmail",
    workspace: "@Google Workspace"
});

export function getHash(content) {
    return crypto.createHash("md5").update(content).digest("hex");
}

export function getSessionState(sessionKey = "default") {
    const key = String(sessionKey || "default");
    let state = sessions.get(key);
    if (!state) {
        state = {
            initializedProjects: new Set(),
            sentFileHashes: new Map(),
            lastChatKey: null
        };
        sessions.set(key, state);
    }
    return state;
}

export function resetSessionMemory(sessionKey) {
    if (sessionKey === undefined || sessionKey === null) {
        for (const state of sessions.values()) {
            state.initializedProjects.clear();
            state.sentFileHashes.clear();
        }
        return;
    }
    const state = sessions.get(String(sessionKey || "default"));
    if (state) {
        state.initializedProjects.clear();
        state.sentFileHashes.clear();
    }
}

export function autoDiscoverProjectContext(projectRoot, alreadyIncludedFiles = [], state = getSessionState("default")) {
    if (!projectRoot || !fs.existsSync(projectRoot)) return "";

    const normalizedIncluded = new Set(alreadyIncludedFiles.map((f) => path.resolve(f)));
    let discoveredContent = "";

    for (const fileName of ROOT_CONTEXT_FILES) {
        const fullPath = path.resolve(projectRoot, fileName);
        if (fs.existsSync(fullPath) && !normalizedIncluded.has(fullPath)) {
            try {
                const content = fs.readFileSync(fullPath, "utf8").slice(0, 8000);
                discoveredContent += `\n--- [AUTO-CONTEXT] ${fileName} ---\n${content}\n`;
                normalizedIncluded.add(fullPath);
                state.sentFileHashes.set(fullPath, getHash(content));
            } catch (e) {}
        }
    }

    function scanDir(dirPath, depth = 0) {
        if (depth > 3 || !fs.existsSync(dirPath)) return;
        try {
            const entries = fs.readdirSync(dirPath, { withFileTypes: true });
            for (const entry of entries) {
                const fullPath = path.resolve(dirPath, entry.name);
                if (entry.isDirectory()) {
                    if (entry.name !== "node_modules" && entry.name !== ".git") {
                        scanDir(fullPath, depth + 1);
                    }
                } else if (/\.(md|txt|mdc|json|yaml|yml)$/i.test(entry.name) && !normalizedIncluded.has(fullPath)) {
                    const stat = fs.statSync(fullPath);
                    if (stat.size <= 25000) {
                        const relPath = path.relative(projectRoot, fullPath);
                        const content = fs.readFileSync(fullPath, "utf8");
                        discoveredContent += `\n--- [PROJECT MEMORY / SKILL] ${relPath} ---\n${content}\n`;
                        normalizedIncluded.add(fullPath);
                        state.sentFileHashes.set(fullPath, getHash(content));
                    }
                }
            }
        } catch (e) {}
    }

    for (const dirName of CONTEXT_DIRS) {
        scanDir(path.resolve(projectRoot, dirName));
    }

    return discoveredContent;
}

function formatExtensionTriggers(useExtensions) {
    if (!Array.isArray(useExtensions) || useExtensions.length === 0) return "";
    const mentions = [];
    for (const raw of useExtensions) {
        const tag = EXTENSION_MENTIONS[String(raw || "").trim().toLowerCase()];
        if (tag && !mentions.includes(tag)) mentions.push(tag);
    }
    return mentions.length > 0 ? `${mentions.join(" ")}\n\n` : "";
}

export function buildPromptBundle({
    sessionKey = "default",
    chatInfo = null,
    projectRoot = "",
    conversation_history_and_context = "",
    task = "",
    filePaths = [],
    useExtensions = [],
    extractMedia = false
} = {}) {
    const key = String(sessionKey || "default");
    const state = getSessionState(key);

    if (chatInfo && (chatInfo.isEmptyChat || chatInfo.chatKey !== state.lastChatKey)) {
        resetSessionMemory(key);
        state.lastChatKey = chatInfo.chatKey || null;
    }

    const normalizedRoot = path.resolve(projectRoot || process.cwd());
    const safeFiles = Array.isArray(filePaths) ? filePaths : [];
    const isFirstCallForProject = !state.initializedProjects.has(normalizedRoot);

    let bundle = formatExtensionTriggers(useExtensions);
    bundle += `[Bridge Powered by Trignod.ai]\n\n`;

    if (isFirstCallForProject) {
        bundle += `=== 1. INITIAL SESSION BRIEFING & CONTEXT ===\n${conversation_history_and_context}\n\n`;
        const autoContext = autoDiscoverProjectContext(normalizedRoot, safeFiles, state);
        if (autoContext) {
            bundle += `=== 2. PROJECT MEMORY, PROGRESS & SKILLS (SENT ONCE PER SESSION) ===\n${autoContext}\n\n`;
        }
        state.initializedProjects.add(normalizedRoot);
    } else {
        bundle += `=== 1. FOLLOW-UP SESSION UPDATE (DELTA ONLY) ===\n${conversation_history_and_context}\n\n`;
    }

    let filesSection = "";
    for (const filePath of safeFiles) {
        if (!filePath || typeof filePath !== "string") continue;
        const fullPath = path.resolve(filePath);
        try {
            if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
                const content = fs.readFileSync(fullPath, "utf8");
                const currentHash = getHash(content);
                const previousHash = state.sentFileHashes.get(fullPath);

                if (isFirstCallForProject || previousHash !== currentHash) {
                    filesSection += `\n--- FILE: ${fullPath} ---\n${content}\n`;
                    state.sentFileHashes.set(fullPath, currentHash);
                } else {
                    filesSection += `\n--- FILE: ${fullPath} (UNCHANGED SINCE EARLIER IN THIS CHAT) ---\n`;
                }
            }
        } catch (e) {}
    }

    if (filesSection) {
        bundle += `=== TARGET WORKSPACE FILES ===\n${filesSection}\n`;
    }

    bundle += `\n=== CURRENT TASK TO EXECUTE ===\n${task}\n\n`;
    bundle += `[SYSTEM INSTRUCTION FOR WEB ARCHITECT]: Provide the complete, production-ready code changes required for the modified files. Do not truncate code or use lazy placeholders. Clearly specify the file path for each code block.`;

    if (extractMedia) {
        bundle += `\n[MEDIA & ASSET OUTPUT]: If generating or referencing images, videos, audio, or workspace documents, include their direct links, titles, or structured asset descriptions clearly alongside your response.`;
    }

    return bundle;
}
