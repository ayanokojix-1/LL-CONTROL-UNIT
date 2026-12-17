import { EventEmitter } from "node:events";
import WebSocket from "ws";

// The realtime connection (wss://lagoslife.app/live), ported from lagoskit's live.js.
//
// Connecting: GET /api/live (with cookies) -> { url } -> open the socket.
// Typing:
//   in:  {"t":"typing","from":"<user id>","on":true|false}
//   out: {"t":"typing","k":"<tt>","on":true|false}   (tt comes with every messages response)
//
// New messages: {"t":"msg","m":{ id, fromId, body, at, ... }}. The message itself only comes when the
// socket is opened with &v=2 (what the game does), so it's added to the URL.
//
// Events: "open", "close", "event" (every JSON message), "typing" ({ id, on }), "message" (m).
// The chat loop also uses "event" as a hint that something happened, to check the inbox sooner.

const PING_EVERY = 20_000; // the site pings after ~25s of silence
const TYPING_STALE = 8_000; // the site re-sends "on" every 4s while typing; no news for 8s = stopped
const TYPING_REPEAT = 4_000; // how often we re-send "on" while we're "typing"
const MAX_BACKOFF = 60_000;

// The `e` (expiry, ms) inside a "<base64url JSON>.<signature>" token.
const expiry = (token) => {
    try {
        return JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString()).e ?? 0;
    } catch {
        return 0;
    }
};

export class Live extends EventEmitter {
    constructor(client) {
        super();
        this.client = client;
        this.ws = null;
        this.running = false;
        this.backoff = 2_000;
        this.typing = new Map(); // person id -> time of their last "on"
        this.on("error", () => {}); // an unhandled "error" event would crash the app
    }

    get connected() {
        return this.ws?.readyState === WebSocket.OPEN;
    }

    start() {
        if (this.running) return this;
        this.running = true;
        this.connect();
        return this;
    }

    stop() {
        this.running = false;
        clearTimeout(this.retryTimer);
        this.ws?.terminate();
        this.ws = null;
    }

    // Resolves true once connected, false after `timeout` ms.
    ready(timeout = 10_000) {
        if (this.connected) return Promise.resolve(true);
        this.start();
        return new Promise((resolve) => {
            const onOpen = () => {
                clearTimeout(timer);
                resolve(true);
            };
            const timer = setTimeout(() => {
                this.off("open", onOpen);
                resolve(false);
            }, timeout);
            this.once("open", onOpen);
        });
    }

    async connect() {
        if (!this.running || this.ws) return;
        let url = null;
        try {
            url = await this.client.liveUrl();
        } catch (err) {
            this.emit("error", err);
        }
        if (!url) return this.retry();
        if (!this.running || this.ws) return;

        url += url.includes("?") ? "&v=2" : "?v=2";
        const ws = new WebSocket(url, { headers: { Origin: "https://lagoslife.app", Cookie: this.client.cookie() } });
        this.ws = ws;
        let pinger;

        ws.on("open", () => {
            this.backoff = 2_000;
            pinger = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send("ping"), PING_EVERY);
            this.emit("open");
        });

        ws.on("message", (raw) => {
            const text = String(raw);
            if (text === "pong") return;
            let event;
            try {
                event = JSON.parse(text);
            } catch {
                return;
            }
            if (event.t === "typing" && event.from) {
                if (event.on) this.typing.set(event.from, Date.now());
                else this.typing.delete(event.from);
                this.emit("typing", { id: event.from, on: !!event.on });
            }
            if (event.t === "msg" && event.m && typeof event.m === "object") this.emit("message", event.m);
            this.emit("event", event);
        });

        ws.on("close", () => {
            clearInterval(pinger);
            if (this.ws === ws) this.ws = null;
            this.emit("close");
            this.retry();
        });

        ws.on("error", (err) => {
            this.emit("error", err);
            ws.terminate();
        });
    }

    retry() {
        if (!this.running) return;
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.connect(), this.backoff);
        this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF);
    }

    send(event) {
        if (!this.connected) return false;
        try {
            this.ws.send(JSON.stringify(event));
            return true;
        } catch {
            return false;
        }
    }

    // Is this person typing to us right now?
    isTyping(id) {
        const at = this.typing.get(id);
        if (at && Date.now() - at < TYPING_STALE) return true;
        this.typing.delete(id);
        return false;
    }

    // A typing key for the chat with `id` that won't expire in the next 15 seconds.
    async key(id) {
        const tt = this.client.typingKeys.get(id);
        if (tt && expiry(tt) - Date.now() >= 15_000) return tt;
        return this.client.typingKey(id);
    }

    // Shows "typing…" in the chat with `id` for `seconds`, then clears it.
    // Resolves true when done, or false right away if it can't (no key, not connected). Never throws.
    async typingFor(id, seconds) {
        const k = await this.key(id).catch(() => null);
        if (!k || !(await this.ready())) return false;
        const end = Date.now() + seconds * 1000;
        while (Date.now() < end) {
            if (!this.send({ t: "typing", k, on: true })) return false;
            await new Promise((r) => setTimeout(r, Math.min(TYPING_REPEAT, end - Date.now())));
        }
        this.send({ t: "typing", k, on: false });
        return true;
    }

    stopTyping(id) {
        const k = this.client.typingKeys.get(id);
        return !!k && this.send({ t: "typing", k, on: false });
    }
}
