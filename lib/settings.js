import { DEFAULT_SETTINGS } from "./config.js";
import { loadAll, makeSaver } from "./db.js";
import { mask } from "./util.js";

// The global Settings (one database row): AI, bank, WhatsApp number, ignore list.
// Loaded once at startup and kept in memory; every change is saved straight away.

const saveDoc = makeSaver("settings");
export let settings = structuredClone({ _id: "global", ...DEFAULT_SETTINGS });

// Older versions had a global AI switch and a global Gemini key. The AI is now set per account
// (its own switch and its own key), so those two old fields are dropped when loading.
const withoutOldAiFields = ({ enabled, apiKey, ...rest } = {}) => rest;

// Missing keys (e.g. a setting added in a later version) come from the defaults.
function withDefaults(saved) {
    const d = structuredClone(DEFAULT_SETTINGS);
    return {
        _id: "global",
        ...d,
        ...saved,
        ai: { ...d.ai, ...withoutOldAiFields(saved.ai), tools: { ...d.ai.tools, ...saved.ai?.tools } },
        bank: { ...d.bank, ...saved.bank, mail: { ...d.bank.mail, ...saved.bank?.mail } },
    };
}

export async function loadSettings() {
    const [saved] = await loadAll("settings", "WHERE id = $1", ["global"]);
    settings = withDefaults(saved ?? {});
    return settings;
}

export const saveSettings = () => saveDoc(settings);

// The Gemini key an account uses (each account has its own, set in its Settings tab).
export const keyFor = (doc) => doc?.geminiKey || "";

// The AI can only run for an account that has a Gemini key. (Its own on/off switch is checked in chat.js.)
export const aiReady = (doc) => Boolean(keyFor(doc));

// What the browser is allowed to see: secrets are masked.
export function publicSettings() {
    const s = settings;
    return {
        ai: s.ai,
        bank: { ...s.bank, mail: { ...s.bank.mail, password: mask(s.bank.mail.password) } },
        ownerWhatsapp: s.ownerWhatsapp,
        ignoreUsers: s.ignoreUsers,
        allJobsSkip: s.allJobsSkip,
    };
}

// Saves what the Settings page sent. Only known fields are taken; anything wrong throws a readable
// error and nothing is changed. Blank secret fields mean "keep the saved one".
export function applySettings(input = {}) {
    const next = structuredClone(settings);

    if (input.ai) {
        const ai = input.ai;
        if (ai.model !== undefined) {
            const model = String(ai.model).trim();
            if (!/^[\w.-]{3,60}$/.test(model)) throw new Error("The model name looks wrong (e.g. gemini-3.5-flash-lite)");
            next.ai.model = model;
        }
        if (ai.thinking !== undefined) {
            if (!["off", "low", "medium", "high"].includes(ai.thinking)) throw new Error("Thinking must be off, low, medium or high");
            next.ai.thinking = ai.thinking;
        }
        // An empty instruction (or "Reset to default") means: use the built-in default.
        if (ai.systemInstruction !== undefined) {
            const text = String(ai.systemInstruction ?? "").trim();
            if (text.length > 20_000) throw new Error("The system instruction is too long (20,000 characters max)");
            next.ai.systemInstruction = text || null;
        }
        if (ai.tools) for (const name of Object.keys(next.ai.tools)) if (name in ai.tools) next.ai.tools[name] = Boolean(ai.tools[name]);
    }

    if (input.bank) {
        const bank = input.bank;
        if (bank.accountDetails !== undefined) {
            const text = String(bank.accountDetails).trim();
            if (!text) throw new Error("Enter the bank account details customers pay to");
            if (text.length > 300) throw new Error("The account details are too long");
            next.bank.accountDetails = text;
        }
        if (bank.mail) {
            if (bank.mail.host !== undefined) next.bank.mail.host = String(bank.mail.host).trim() || "imap.gmail.com";
            if (bank.mail.user !== undefined) next.bank.mail.user = String(bank.mail.user).trim();
            if (bank.mail.password) next.bank.mail.password = String(bank.mail.password).replace(/\s+/g, ""); // Gmail shows app passwords with spaces
        }
        if (bank.kudaSender !== undefined) {
            const sender = String(bank.kudaSender).trim().toLowerCase();
            if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(sender)) throw new Error("The Kuda sender must be an email address");
            next.bank.kudaSender = sender;
        }
    }

    if (input.ownerWhatsapp !== undefined) {
        const phone = String(input.ownerWhatsapp).trim();
        if (!/^\+?[\d\s-]{7,20}$/.test(phone)) throw new Error("The WhatsApp number looks wrong");
        next.ownerWhatsapp = phone;
    }

    if (input.ignoreUsers !== undefined) {
        const list = Array.isArray(input.ignoreUsers) ? input.ignoreUsers : String(input.ignoreUsers).split(/[\s,]+/);
        next.ignoreUsers = [...new Set(list.map((u) => String(u).trim().replace(/^@/, "")).filter(Boolean))].slice(0, 200);
    }

    // Accounts switched off in Settings → Jobs: "Start all jobs" / "Stop all jobs" skip them.
    if (input.allJobsSkip !== undefined) {
        if (!Array.isArray(input.allJobsSkip)) throw new Error("The jobs list must be a list of accounts");
        const ids = input.allJobsSkip.map((id) => String(id)).filter((id) => /^[\w-]{1,64}$/.test(id));
        next.allJobsSkip = [...new Set(ids)].slice(0, 200);
    }

    settings = next;
    return saveSettings();
}

// True when Settings → Jobs has this account switched on for "Start all jobs" / "Stop all jobs".
export const inAllJobs = (id) => !settings.allJobsSkip.includes(id);

export const isIgnored =(username) => settings.ignoreUsers.some((u) => u.toLowerCase() === String(username ?? "").toLowerCase());
