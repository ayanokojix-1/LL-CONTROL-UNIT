import { randomInt } from "node:crypto";
import { MAX_CHUNK } from "../config.js";
import { delay } from "../util.js";

// Sending in-game coins for ONE account (ported from lagoskit's money.js + LL-AUTO's transfers.js).
//
// - One transfer at a time, then a 31s cooldown (the game's own limit).
// - At most ₦1T per transfer (the game raised it from 100B); bigger amounts are split by sendLarge().
// - If Lagos Life asks for a two-step code, a code is requested, read from the account's
//   Lagos Life mailbox, submitted, and the same transfer is sent again with the same idempotency key.

export const COOLDOWN_MS = 31_000;
const MAX_RETRY_WAIT = 60_000;
const NETWORK_RETRY_DELAY = 2_000;

// A transfer's `key`, the way the game makes it: 24 random lowercase letters and digits, with at least
// one of each (e.g. "w597vf2d3ywx4fmx3h7brgk4").
const KEY_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
export function transferKey() {
    for (;;) {
        let key = "";
        for (let i = 0; i < 24; i++) key += KEY_CHARS[randomInt(KEY_CHARS.length)];
        if (/[a-z]/.test(key) && /\d/.test(key)) return key;
    }
}

// code: INVALID | RATE_LIMITED | TWO_FACTOR | REJECTED | SERVER | NETWORK | AUTH
// `ambiguous` = the request may have reached the server, so the money MAY have moved.
// retryAfter (ms) is set for RATE_LIMITED.
export class TransferError extends Error {
    constructor(message, { code, status, retryAfter, ambiguous = false } = {}) {
        super(message);
        this.name = "TransferError";
        this.code = code;
        this.status = status;
        this.retryAfter = retryAfter;
        this.ambiguous = ambiguous;
    }
}

// Nothing moved, so it's safe to try again later.
export const isTemporary = (err) => err.code === "RATE_LIMITED" || (err.code === "NETWORK" && !err.ambiguous);

const rateLimited = (ms, status) =>
    new TransferError(`Rate limited, try again in ${Math.ceil(ms / 1000)}s`, { code: "RATE_LIMITED", status, retryAfter: ms });

// Connection errors where the request never left this machine: safe to retry.
const NEVER_SENT = ["ENOTFOUND", "ECONNREFUSED", "ENETUNREACH", "EAI_AGAIN", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"];

export class Money {
    // getPin() -> the account's transfer PIN. getCode(after) -> the two-step code from an email
    // that arrived after `after` (ms). log(text) writes to the account's log.
    // onSent(to) is called after every transfer that went through (the account re-reads its balance).
    constructor(client, { getPin, getCode, log, onSent = () => {} }) {
        this.onSent = onSent;
        this.client = client;
        this.getPin = getPin;
        this.getCode = getCode;
        this.log = log;
        this.blockedUntil = 0;
        this.sending = false;
        this.twoFactorRun = null;
    }

    // Milliseconds until the next transfer is allowed (0 = now).
    cooldownRemaining() {
        return Math.max(0, this.blockedUntil - Date.now());
    }

    // One transfer (at most ₦1T). Handles two-step codes. `retries` re-attempts only failures
    // where no money can have moved. Ambiguous failures are NEVER retried.
    async send({ to, amount, retries = 0 }) {
        const idempotencyKey = transferKey(); // the same key if we have to send again after verifying
        for (let round = 0; ; round++) {
            try {
                return await this.sendWithRetries({ to, amount, retries, idempotencyKey });
            } catch (err) {
                if (err.code !== "TWO_FACTOR" || round >= 2) throw err;
                await this.solveTwoFactor();
            }
        }
    }

    // Any amount: split into ₦1T transfers, waiting out the cooldown between them.
    // onChunk(sentSoFar, total) is called after each transfer.
    async sendLarge({ to, amount, onChunk = () => {} }) {
        let sent = 0;
        while (sent < amount) {
            const wait = this.cooldownRemaining();
            if (wait > 0) await delay(wait + 500);
            const chunk = Math.min(MAX_CHUNK, amount - sent);
            try {
                await this.send({ to, amount: chunk, retries: 3 });
            } catch (err) {
                // Someone else (the AI paying out) took the slot: wait and try this chunk again.
                if (err.code === "RATE_LIMITED") continue;
                err.sentSoFar = sent;
                throw err;
            }
            sent += chunk;
            onChunk(sent, amount);
        }
        return sent;
    }

    async sendWithRetries({ to, amount, retries, idempotencyKey }) {
        for (let attempt = 0; ; attempt++) {
            try {
                return await this.sendOnce({ to, amount, idempotencyKey });
            } catch (err) {
                const wait = this.retryDelay(err);
                if (attempt >= retries || wait === null) throw err;
                await delay(wait);
            }
        }
    }

    retryDelay(err) {
        if (err.code === "RATE_LIMITED" && err.retryAfter <= MAX_RETRY_WAIT) return err.retryAfter;
        if (err.code === "NETWORK" && !err.ambiguous) return NETWORK_RETRY_DELAY;
        return null;
    }

    async sendOnce({ to, amount, idempotencyKey }) {
        if (!to) throw new TransferError("Missing recipient", { code: "INVALID" });
        if (!Number.isSafeInteger(amount) || amount <= 0) throw new TransferError("Amount must be a positive whole number", { code: "INVALID" });
        if (amount > MAX_CHUNK) throw new TransferError("Amount is above the ₦1T per-transfer limit", { code: "INVALID" });
        const pin = this.getPin();
        if (!pin) throw new TransferError("No transfer PIN saved for this account (set it in the account's Settings tab)", { code: "INVALID" });

        // Also covers two transfers started at the same moment.
        const wait = this.sending ? COOLDOWN_MS : this.cooldownRemaining();
        if (wait > 0) throw rateLimited(wait);

        this.sending = true;
        let res, data;
        try {
            ({ res, data } = await this.client.sendMoneyRequest({ to, amount, pin, idempotencyKey }));
        } catch (err) {
            const neverSent = NEVER_SENT.includes(err.cause?.code ?? err.code);
            throw new TransferError(`Network error: ${err.cause?.message ?? err.message}`, { code: "NETWORK", ambiguous: !neverSent });
        } finally {
            this.sending = false;
        }

        if (res.ok && data?.ok !== false) {
            this.blockedUntil = Date.now() + COOLDOWN_MS;
            this.onSent(to);
            return data;
        }
        const reason = data?.error || data?.message || `HTTP ${res.status}`;
        // "Type your two-step code to send this much." Nothing moved.
        if (data?.code === "two_factor_step") throw new TransferError(reason, { code: "TWO_FACTOR", status: res.status });
        if (res.status === 429) {
            const seconds = Number(res.headers.get("retry-after"));
            const retryAfter = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : COOLDOWN_MS;
            this.blockedUntil = Date.now() + retryAfter;
            throw rateLimited(retryAfter, res.status);
        }
        if (res.status === 401) throw new TransferError("Lagos Life logged this account out", { code: "AUTH", status: 401 });
        if (res.status >= 500) throw new TransferError(`Server error: ${reason}`, { code: "SERVER", status: res.status, ambiguous: true });
        throw new TransferError(reason, { code: "REJECTED", status: res.status });
    }

    // One verification at a time for this account, shared by every transfer waiting on it.
    solveTwoFactor() {
        this.twoFactorRun ??= (async () => {
            try {
                const requestedAt = Date.now();
                const sent = await this.client.twoFactorSend();
                if (!sent.sent) throw new Error(sent.error);
                this.log(`two-step code requested${sent.to ? ` (sent to ${sent.to})` : ""}, reading it from the mailbox`);
                const code = await this.getCode(requestedAt);
                const result = await this.client.twoFactorVerify(code);
                if (!result.ok) throw new Error(`two-step verify failed: ${result.error}`);
                this.log("two-step verified ✅");
            } finally {
                this.twoFactorRun = null;
            }
        })();
        return this.twoFactorRun;
    }
}

// "5B" -> 5_000_000_000, "1.5t" -> 1_500_000_000_000, "10,000" -> 10000. null if not an amount.
const UNITS = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
export function parseAmount(text) {
    const match = /^(\d[\d,]*(?:\.\d+)?|\.\d+)\s*([kmbt])?$/i.exec(String(text ?? "").trim());
    if (!match) return null;
    const amount = Math.round(Number(match[1].replace(/,/g, "")) * (UNITS[match[2]?.toLowerCase()] ?? 1));
    return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

// 50_000_000_000 -> "₦50B"
export function formatAmount(amount) {
    for (const [suffix, size] of [["T", 1e12], ["B", 1e9], ["M", 1e6]]) {
        if (amount >= size && amount % (size / 1000) === 0) return `₦${amount / size}${suffix}`;
    }
    return `₦${amount.toLocaleString("en-NG")}`;
}
