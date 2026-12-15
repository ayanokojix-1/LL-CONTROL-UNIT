import crypto from "node:crypto";
import { LL_API, LL_DEV } from "../config.js";

// Talks to lagoslife.app for ONE logged-in account. The browser never sees these cookies.
// (Same requests as lagoskit in LL-AUTO and lib/lagos.js in LL-AUTO-SELL, using fetch.)

const BASE_HEADERS = {
    accept: "*/*",
    "content-type": "application/json",
    origin: "https://lagoslife.app",
    referer: "https://lagoslife.app/",
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
};

// A failed Lagos Life request. `status` is the HTTP status (0 = no answer), `data` the JSON body.
// code "AUTH" = Lagos Life logged this account out (401).
export class LagosError extends Error {
    constructor(message, { status = 0, data = null, code } = {}) {
        super(message);
        this.status = status;
        this.data = data;
        this.code = code ?? (status === 401 ? "AUTH" : undefined);
    }
}

// Set-Cookie headers -> { name: value }
function readCookies(res) {
    const out = {};
    for (const line of res.headers.getSetCookie?.() ?? []) {
        const [pair] = line.split(";");
        const i = pair.indexOf("=");
        if (i > 0) out[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
    }
    return out;
}

// The ll_pass cookie is "<base64url JSON>.<signature>"; the JSON holds the account's own
// id (i), username (u) and display name (n).
export function userFromPass(pass) {
    try {
        const { i, u, n } = JSON.parse(Buffer.from(String(pass).split(".")[0], "base64url").toString());
        return { id: i, username: u, name: n };
    } catch {
        return { id: undefined, username: undefined, name: undefined };
    }
}

// One HTTP request. Never throws for an HTTP error status (callers decide); throws only when there
// was no answer at all (network down, timeout).
async function rawCall(method, path, { query, body, cookie, headers = {}, timeout = 20_000 } = {}) {
    const url = new URL(LL_API + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
    const res = await fetch(url, {
        method,
        headers: { ...BASE_HEADERS, cookie, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
        cache: "no-store",
    });
    const text = await res.text();
    let data;
    try {
        data = text ? JSON.parse(text) : {};
    } catch {
        data = { error: text.slice(0, 300) };
    }
    return { res, data };
}

const describe = (data) => data?.error ?? data?.message ?? JSON.stringify(data ?? {}).slice(0, 200);

// username + password -> { auth: { ll_session, ll_pass }, user: { id, username, name } }
// The password is only used for this request and never saved.
export async function loginToLagos(username, password) {
    const r1 = await rawCall("POST", "/auth/login", { body: { username, password }, cookie: `ll_dev=${LL_DEV}` });
    if (!r1.res.ok) throw new LagosError(`Login failed: ${describe(r1.data)}`, { status: r1.res.status, data: r1.data, code: "LOGIN" });
    const { ll_session } = readCookies(r1.res);
    if (!ll_session) throw new LagosError("Login worked but Lagos Life sent no session cookie");

    const r2 = await rawCall("GET", "/auth/me", { cookie: `ll_dev=${LL_DEV}; ll_session=${ll_session}` });
    if (!r2.res.ok) throw new LagosError(`Account check failed: ${describe(r2.data)}`, { status: r2.res.status, data: r2.data });
    const { ll_pass } = readCookies(r2.res);
    if (!ll_pass) throw new LagosError("Lagos Life did not send the second login cookie (ll_pass)");

    const user = userFromPass(ll_pass);
    if (!user.id) throw new LagosError("Logged in, but couldn't read the account id from the login cookie");
    user.username ??= r2.data?.user?.username ?? r2.data?.username ?? username;
    return { auth: { ll_session, ll_pass }, user };
}

export class LagosClient {
    // auth: { ll_session, ll_pass }. onAuthChange(auth) is called when Lagos Life hands out new
    // cookies (after a two-step verification), so the account can save them.
    constructor(auth, { onAuthChange = () => {} } = {}) {
        this.auth = auth;
        this.onAuthChange = onAuthChange;
        this.blocked = new Map(); // person id -> "blocked" flag from the last messages response
        this.typingKeys = new Map(); // person id -> tt (signed key used to show "typing…")
    }

    get user() {
        return userFromPass(this.auth.ll_pass);
    }

    cookie() {
        return `ll_dev=${LL_DEV}; ll_session=${this.auth.ll_session}; ll_pass=${this.auth.ll_pass}`;
    }

    // A request that must succeed: throws LagosError on any error status or { ok: false }.
    async call(method, path, { what, ...options } = {}) {
        const { res, data } = await rawCall(method, path, { ...options, cookie: this.cookie() });
        if (!res.ok || data?.ok === false) {
            throw new LagosError(`${what ?? path} failed: ${res.status} ${describe(data)}`, { status: res.status, data });
        }
        return { data, res };
    }

    // ---- messages ----

    // Every conversation, newest first: [{ id, username, name, at, unread, last: { body, mine }, online }]
    async inbox() {
        const { data } = await this.call("GET", "/messages", { what: "Loading the inbox", timeout: 15_000 });
        return data.threads ?? [];
    }

    // Messages with one person: [{ id, at, mine, body, social, seen, money, reply }].
    // `since` (ms) = only messages from that time on (inclusive).
    async messages(id, since) {
        const { data } = await this.call("GET", "/messages", { query: { with: id, since }, what: "Loading messages", timeout: 15_000 });
        this.blocked.set(id, data.blocked === true);
        // Every messages response carries `tt`, the typing key for this chat.
        if (data.blocked) this.typingKeys.delete(id);
        else if (data.tt) this.typingKeys.set(id, data.tt);
        return data.messages ?? [];
    }

    // Was the chat with `id` blocked, as of the last messages() call?
    isBlocked(id) {
        return this.blocked.get(id) === true;
    }

    // `replyTo`: optional id of a message in this chat to quote (Lagos Life shows it above the new one).
    async send(id, body, replyTo = null) {
        const cid = crypto.randomBytes(10).toString("hex");
        const payload = replyTo ? { to: id, body, cid, reply: replyTo } : { to: id, body, cid };
        const { data } = await this.call("POST", "/messages", { body: payload, what: "Sending the message" });
        return data;
    }

    // The account's coin balance in naira: `game.money` in the game save (e.g. 2694007577202 = ₦2.69T).
    async balance() {
        const { data } = await this.call("GET", "/save", { what: "Reading the balance", timeout: 15_000 });
        const money = data?.game?.money;
        if (typeof money !== "number" || !Number.isFinite(money)) throw new LagosError("The game save has no balance (game.money) in it");
        return Math.floor(money);
    }

    // Blocks (block = true) or unblocks someone. Lagos Life then hides the chat from the inbox.
    async block(id, block = true) {
        const { data } = await this.call("POST", "/block", { body: { userId: id, block }, what: block ? "Blocking" : "Unblocking" });
        return data;
    }

    // The people this account has blocked: [{ id, username }].
    async blockedList() {
        const { data } = await this.call("GET", "/block", { what: "Loading the blocked list", timeout: 15_000 });
        return (data.blocked ?? []).map((p) => ({ id: p.id, username: p.username }));
    }

    // Deletes one of your messages (for both sides).
    async deleteMessage(id) {
        await this.call("DELETE", "/messages", { body: { id }, what: "Deleting the message" });
    }

    // Changes the text of one of your messages.
    async editMessage(id, body) {
        await this.call("PATCH", "/messages", { body: { id, body }, what: "Editing the message" });
    }

    // A fresh typing key for the chat with `id` (null when blocked).
    async typingKey(id) {
        await this.messages(id, Date.now());
        return this.typingKeys.get(id) ?? null;
    }

    // ---- players ----

    async searchPlayers(q) {
        const { data } = await this.call("GET", "/players", { query: { q }, what: "Player search", timeout: 15_000 });
        return data.players ?? [];
    }

    // Is this person still in the player search? Someone who blocked us drops out of it; if the
    // search itself is refused, it's our session that's dead. -> "blocked" | "visible" | "session" | "unknown"
    async searchFor(id, username) {
        try {
            const players = await this.searchPlayers(username);
            const found = players.some((p) => p.id === id || p.username?.toLowerCase() === username?.toLowerCase());
            return found ? "visible" : "blocked";
        } catch (err) {
            return err.status === 401 || err.status === 403 ? "session" : "unknown";
        }
    }

    // ---- jobs ----

    async jobs() {
        return (await this.call("GET", "/jobs", { what: "Loading jobs" })).data;
    }

    async postJob({ title, fee, hours }) {
        return (await this.call("POST", "/jobs", { body: { action: "post", kind: "custom", fee, title, hours }, what: "Posting the job" })).data;
    }

    async cancelJob(id) {
        return (await this.call("POST", "/jobs", { body: { action: "cancel", id }, what: "Cancelling the job" })).data;
    }

    // ---- live connection ----

    async liveUrl() {
        const { data } = await this.call("GET", "/live", { what: "Live connection", timeout: 15_000 });
        return data.url ?? null;
    }

    // ---- money (see money.js; this is the bare request) ----

    // -> { res, data } without throwing for HTTP errors, so money.js can read every detail.
    // `idempotencyKey`: the transfer's `key` (see transferKey in money.js); the same key is sent again
    // when a two-step code interrupts, so Lagos Life never sends the money twice.
    sendMoneyRequest({ to, amount, pin, idempotencyKey }) {
        return rawCall("POST", "/send", {
            body: { to, amount, pin, key: idempotencyKey, guardOk: true },
            cookie: this.cookie(),
            headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : {},
            timeout: 15_000,
        });
    }

    // ---- two-step (email code) ----

    // Asks Lagos Life to email a code. -> { sent, to?, error? }
    async twoFactorSend() {
        const { res, data } = await rawCall("POST", "/auth/2fa", { body: { action: "send" }, cookie: this.cookie() });
        if (data?.sent) return { sent: true, to: data.to };
        return { sent: false, error: data?.error || `Could not send the code (${res.status})` };
    }

    // Submits the emailed code. Lagos Life answers with fresh login cookies, which are kept. -> { ok, error? }
    async twoFactorVerify(code) {
        if (!/^\d{4,8}$/.test(String(code))) return { ok: false, error: "not a numeric code" };
        const { res, data } = await rawCall("POST", "/auth/2fa", { body: { action: "step", code: String(code) }, cookie: this.cookie() });
        if (!data?.ok) return { ok: false, error: data?.error || `Verification failed (${res.status})` };
        const fresh = readCookies(res);
        if (fresh.ll_session || fresh.ll_pass) {
            this.auth = { ...this.auth, ...(fresh.ll_session && { ll_session: fresh.ll_session }), ...(fresh.ll_pass && { ll_pass: fresh.ll_pass }) };
            this.onAuthChange(this.auth);
        }
        return { ok: true };
    }
}

// ---- How errors are read ----

// What a block looks like from our side: a coded error, or a refusal that says so.
export const isBlocked = (err) => err?.code === "BLOCKED" || /block/i.test(String(err?.data?.error ?? err?.data?.message ?? ""));
export const isForbidden = (err) => err?.status === 403;
export const isAuthError = (err) => err?.code === "AUTH";
