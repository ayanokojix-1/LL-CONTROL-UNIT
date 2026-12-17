// Everything you'd want to tweak lives in this file.
// Secrets (Lagos Life logins, PINs, mail passwords, the Gemini key) are NOT here:
// you type them into the website, and they are saved in the database (PostgreSQL).

// Load the .env file next to package.json, if there is one (Node's built-in version of dotenv).
// Variables already set by the host (Render / Railway settings) are never overwritten by it.
try {
    process.loadEnvFile(new URL("../.env", import.meta.url));
} catch (err) {
    if (err.code !== "ENOENT") throw err; // no .env file is fine (e.g. on Render); a broken one is not
}

const env = (name, fallback) => process.env[name] ?? fallback;

// ---- Server ----
export const PORT = Number(env("PORT", 3200));
export const HOST = env("HOST", "0.0.0.0"); // Render / Railway need 0.0.0.0
export const ADMIN_PASSWORD = env("ADMIN_PASSWORD", ""); // the password for the LLCU website itself
export const DATABASE_URL = env("DATABASE_URL", ""); // PostgreSQL connection string
export const DATABASE_SSL = env("DATABASE_SSL", "") === "true"; // true for most hosted databases reached over the internet
export const SESSION_DAYS = 30; // how long the website keeps you logged in

// ---- Lagos Life ----
export const LL_API = "https://lagoslife.app/api";
// The ll_dev cookie sent at login (the same device id LL-AUTO-SELL uses).
export const LL_DEV = env("LL_DEV", "234z515j6u1w0z5i");

// ---- Price list ----
// Package size in billions -> price in naira. 1T = 1000b.
export const PACKAGES = {
    10: 100,
    30: 300,
    50: 500,
    100: 1000,
    200: 2000,
    500: 5000,
    700: 7000,
    1000: 8000,
    2000: 16000,
};
export const BILLION = 1_000_000_000;
export const MAX_CHUNK = 1000 * BILLION; // the largest single transfer the game allows (₦1T)

// ---- Timing ----
export const INBOX_POLL_MS = 8_000; // how often each account's inbox is checked
export const STEP_DELAY_MS = 2_000; // gap between two messages in a row to one person
export const BALANCE_EVERY_MS = 2 * 60_000; // how often each account's coin balance is re-read (also right after coins go out)
export const LEAD_TTL_MS = 48 * 60 * 60_000; // stop watching a quiet conversation after this

// A person doesn't answer in 3 seconds. Each AI reply waits a random time counted from THEIR newest
// message (so 2-3 quick texts are read together, and a new text restarts the wait)...
export const REPLY_DELAY_MIN_MS = 60_000;
export const REPLY_DELAY_MAX_MS = 90_000;
// ...but never longer than this after their FIRST unanswered text.
export const REPLY_MAX_WAIT_MS = 3 * 60_000;
// Show "typing…" this many seconds before each message the AI sends (0 = off).
export const TYPING_SECONDS = 10;

// ---- AI limits ----
export const AI_RATE_LIMIT_PER_MIN = 12; // per account (each account has its own Gemini key)
export const AI_MAX_CALLS_PER_LEAD = 40; // Gemini calls per order; after this a human takes over
export const AI_ERRORS_BEFORE_HANDOFF = 3;

// ---- Payment check (Kuda alert emails) ----
export const MAIL_LOOKBACK_MS = 60 * 60_000; // look at alerts from the last hour
export const MAIL_CACHE_MS = 20_000; // one mailbox read serves every chat for this long
// Gmail checks per claim, as delays after they first said "sent".
export const CHECK_SCHEDULE_MS = [0, 60_000, 3 * 60_000, 5 * 60_000, 8 * 60_000, 10 * 60_000];
export const TWOFA_WAIT_MS = 2 * 60_000; // how long to wait for a two-step code email

// ---- Defaults for the global Settings page (all editable in the website) ----
export const DEFAULT_SETTINGS = {
    // Shared AI options. The on/off switch and the Gemini key are per account (each account's Settings tab).
    ai: {
        model: "gemini-3.5-flash-lite",
        thinking: "low", // off | low | medium | high
        systemInstruction: null, // null = use the default from lib/ai/prompt.js
        tools: { send_account_details: true, check_payment: true, flag_human: true, stop_replying: true },
    },
    bank: {
        // Sent by code (never typed by the AI) when a customer is ready to pay.
        accountDetails: "2082908236 Kuda\nJEGEDE OLUWASEGUN DAVID",
        mail: { host: "imap.gmail.com", user: "", password: "" }, // receives the Kuda alerts
        kudaSender: "no-reply@kuda.com",
    },
    ownerWhatsapp: "07017895743",
    ignoreUsers: [], // usernames the AI never answers (friends etc.)
    allJobsSkip: [], // account ids the sidebar's "Start all jobs" / "Stop all jobs" leave alone
};

// Lagos Life's two-step code emails ("348382 is your Vatar code").
export const VATAR_SENDER = "noreply@auth.vatar.com";

// When something breaks (a money action fails, or the AI keeps failing for someone), code sends this,
// never the AI, and the chat goes to "Needs you".
export const helpMessage = (whatsapp) =>
    `Sorry, something went wrong on my side. Please message me on WhatsApp: ${whatsapp}. Send your Lagos Life username, why you're messaging me and what the issue is. Messages without those details won't be answered.`;

// ---- Defaults for each account's Jobs tab (from LL-AUTO-SELL) ----
export const DEFAULT_JOBS = {
    job: { title: "who is interested in 1ƙ fôr 100ɓ?", fee: 10_000_000, hours: 0 },
    recurring: true, // cancel + repost when nobody new applies
    jobCount: 1, // jobs kept open at once
    repostAfterMin: 5,
    messages: ["How far? 👋🏾", "Are you interested in the 100b_1000 200b_2000 500b_5000 1T_8000 offer?"],
    stepDelaySec: 2,
    applicantDelaySec: 5,
    pollSec: 60,
    running: false,
};

// ---- Small formatting helpers used everywhere ----
export const sizeLabel = (b) => (b >= 1000 ? `${b / 1000}T` : `${b}b`);
export const priceOf = (b) => PACKAGES[b];
// ₦2000 -> 200 (the package that costs exactly that), or null.
export const packageForAmount = (naira) => {
    const hit = Object.entries(PACKAGES).find(([, price]) => price === naira);
    return hit ? Number(hit[0]) : null;
};
