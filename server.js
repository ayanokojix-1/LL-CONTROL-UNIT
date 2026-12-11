import express from "express";
import crypto from "node:crypto";
import { ADMIN_PASSWORD, HOST, PACKAGES, PORT, SESSION_DAYS } from "./lib/config.js";
import { connectDb, query } from "./lib/db.js";
import { addClient, closeAll } from "./lib/events.js";
import { loadAccounts, loginAccount, registry, removeAccount } from "./lib/accounts.js";
import { DEFAULT_SYSTEM, priceList } from "./lib/ai/prompt.js";
import { TOOL_INFO } from "./lib/ai/tools.js";
import { testGeminiKey } from "./lib/ai/turn.js";
import { testMailbox } from "./lib/mail.js";
import { applySettings, keyFor, loadSettings, publicSettings, settings } from "./lib/settings.js";
import { log } from "./lib/util.js";

// LLCU: the website + its API. One password (ADMIN_PASSWORD) protects everything.

if (ADMIN_PASSWORD.length < 8) {
    console.error("Set ADMIN_PASSWORD (at least 8 characters). It's the password for this website.");
    process.exit(1);
}

// ---- website login ----
// The browser holds only a random token (HttpOnly cookie). Sessions live in the database, so a redeploy
// doesn't log you out, and are cached here so most requests don't touch the database.

const sessionCache = new Map(); // token -> expires (ms)
const readToken = (req) => /(?:^|;\s*)llcu=([a-f0-9]{64})/.exec(req.headers.cookie || "")?.[1];
const sessionCookie = (req, token, maxAgeSec) =>
    `llcu=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${req.secure ? "; Secure" : ""}`;

async function validSession(token) {
    if (!token) return false;
    let expires = sessionCache.get(token);
    if (expires === undefined) {
        const { rows } = await query("SELECT expires FROM sessions WHERE token = $1", [token]);
        if (!rows.length) return false; // unknown tokens are not cached (random cookies can't fill memory)
        expires = rows[0].expires.getTime();
        sessionCache.set(token, expires);
    }
    return expires > Date.now();
}

// Compares in constant time, so the password can't be guessed letter by letter from response times.
function passwordOk(given) {
    const a = crypto.createHash("sha256").update(String(given)).digest();
    const b = crypto.createHash("sha256").update(ADMIN_PASSWORD).digest();
    return crypto.timingSafeEqual(a, b);
}

// At most 8 wrong passwords per 15 minutes from one address.
const failures = new Map(); // ip -> [times]
function tooManyFailures(ip) {
    const recent = (failures.get(ip) ?? []).filter((t) => Date.now() - t < 15 * 60_000);
    failures.set(ip, recent);
    return recent.length >= 8;
}

// ---- app ----

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // Render / Railway sit behind one proxy: real client IP + https detection
app.use(express.json({ limit: "64kb" }));

app.use((req, res, next) => {
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'",
    );
    next();
});

// Every API write must come from our own page: a JSON body plus a header other sites can't send.
app.use("/api", (req, res, next) => {
    if (req.method !== "GET" && req.get("x-llcu") !== "1") return res.status(403).json({ error: "Forbidden" });
    next();
});

app.use(express.static(new URL("./public/", import.meta.url).pathname, { index: "index.html" }));

// Wraps a route: whatever it returns is sent as JSON; a thrown error becomes { error }.
const handle = (fn) => async (req, res) => {
    try {
        res.json((await fn(req, res)) ?? { ok: true });
    } catch (err) {
        res.status(err.httpStatus ?? 400).json({ error: err.message }); // Lagos Life's own status codes are never passed on
    }
};
const notFound = (what) => Object.assign(new Error(`${what} not found`), { httpStatus: 404 });

app.post("/api/login", async (req, res) => {
    if (tooManyFailures(req.ip)) return res.status(429).json({ error: "Too many wrong passwords. Wait 15 minutes." });
    if (!passwordOk(req.body?.password ?? "")) {
        failures.get(req.ip).push(Date.now());
        return res.status(401).json({ error: "Wrong password" });
    }
    const token = crypto.randomBytes(32).toString("hex");
    const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
    await query("INSERT INTO sessions (token, expires) VALUES ($1, $2)", [token, expires]);
    sessionCache.set(token, expires.getTime());
    res.setHeader("Set-Cookie", sessionCookie(req, token, SESSION_DAYS * 86_400));
    res.json({ ok: true });
});

app.post("/api/logout", async (req, res) => {
    const token = readToken(req);
    if (token) {
        sessionCache.delete(token);
        await query("DELETE FROM sessions WHERE token = $1", [token]);
    }
    res.setHeader("Set-Cookie", sessionCookie(req, "", 0));
    res.json({ ok: true });
});

app.get("/api/me", async (req, res) => res.json({ loggedIn: await validSession(readToken(req)) }));

// Everything below needs the website login.
app.use("/api", async (req, res, next) => {
    try {
        if (await validSession(readToken(req))) return next();
    } catch (err) {
        return res.status(503).json({ error: `Database problem: ${err.message}` });
    }
    res.status(401).json({ error: "Not logged in" });
});

// Live updates (new messages, chat list, AI state).
app.get("/api/events", (req, res) => addClient(res));

// Everything the page needs to draw itself.
app.get(
    "/api/state",
    handle(() => ({
        accounts: registry.all().map((a) => a.publicView()),
        settings: publicSettings(),
        packages: PACKAGES,
        priceList: priceList(),
        defaultSystem: DEFAULT_SYSTEM,
        toolInfo: TOOL_INFO,
    })),
);

// ---- global settings ----

app.post(
    "/api/settings",
    handle(async (req) => {
        await applySettings(req.body ?? {});
        return { ok: true, settings: publicSettings() };
    }),
);

app.post(
    "/api/settings/test-bank-mail",
    handle(async () => {
        await testMailbox(settings.bank.mail);
        return { ok: true };
    }),
);

// ---- accounts ----

const account = (req) => {
    const acc = registry.get(req.params.id);
    if (!acc) throw notFound("Account");
    return acc;
};

// Add an account, or log an existing one in again.
app.post(
    "/api/accounts",
    handle(async (req) => {
        const username = String(req.body?.username ?? "").trim();
        const password = String(req.body?.password ?? "");
        if (!username || !password) throw new Error("Enter the Lagos Life username and password");
        const acc = await loginAccount(username, password);
        return { ok: true, account: acc.publicView() };
    }),
);

app.post(
    "/api/accounts/:id/remove",
    handle(async (req) => {
        await removeAccount(account(req).id);
    }),
);

app.post(
    "/api/accounts/:id/settings",
    handle((req) => {
        const acc = account(req);
        acc.updateSettings(req.body ?? {});
        return { ok: true, account: acc.publicView() };
    }),
);

// Tests a Gemini key for this account: the one typed in, else its saved key.
app.post(
    "/api/accounts/:id/test-gemini",
    handle(async (req) => {
        const acc = account(req);
        const key = String(req.body?.apiKey || keyFor(acc.doc));
        if (!key) throw new Error("Enter a Gemini API key first");
        return { ok: true, reply: await testGeminiKey(key, settings.ai.model) };
    }),
);

app.post(
    "/api/accounts/:id/test-mail",
    handle(async (req) => {
        await testMailbox(account(req).doc.llMail);
    }),
);

app.get("/api/accounts/:id/logs", handle((req) => ({ logs: account(req).logs.slice(-200) })));

// ---- chats ----

app.get(
    "/api/accounts/:id/threads",
    handle(async (req) => {
        const acc = account(req);
        if (!acc.chat.threadsLoaded && !acc.doc.loggedOut) await acc.chat.pollInbox().catch((err) => acc.handleError(err, "reading the inbox"));
        return { threads: acc.chat.threadsForPage(), loaded: acc.chat.threadsLoaded };
    }),
);

// Messages with one person (read straight from Lagos Life), plus the AI's state for that chat.
const slimMessage = (m) => ({
    id: m.id,
    at: m.at,
    mine: !!m.mine,
    body: String(m.body ?? ""),
    social: !!m.social,
    seen: !!m.seen,
    money: m.money?.amount ?? null,
    reply: m.reply ? { id: m.reply.id ?? null, body: String(m.reply.body ?? ""), mine: !!m.reply.mine } : null,
});

app.get(
    "/api/accounts/:id/chat/:peer",
    handle(async (req) => {
        const acc = account(req);
        const peer = req.params.peer;
        const since = req.query.since ? Number(req.query.since) : undefined;
        const messages = await acc.client.messages(peer, Number.isFinite(since) ? since : undefined);
        const lead = acc.leads.get(peer);
        const transfer = acc.transfers.get(peer) ?? null;
        return {
            messages: acc.applyMarks(peer, messages.map(slimMessage).sort((a, b) => a.at - b.at)),
            blocked: acc.client.isBlocked(peer),
            lead: lead ? { stage: lead.stage, note: lead.note, aiPaused: lead.aiPaused, package: lead.package ?? null } : null,
            transfer,
        };
    }),
);

// You typing in the page. Saved in the chat's AI history, so the AI never talks over you.
app.post(
    "/api/accounts/:id/chat/:peer/send",
    handle(async (req) => {
        const acc = account(req);
        const body = String(req.body?.body ?? "").trim();
        if (!body) throw new Error("Type a message");
        if (body.length > 2000) throw new Error("That message is too long");
        // Optional: the id of the message being quoted (Lagos Life message ids are short hex strings).
        const reply = req.body?.reply ? String(req.body.reply) : null;
        if (reply && !/^[A-Za-z0-9_-]{1,64}$/.test(reply)) throw new Error("That message can't be quoted");
        await acc.client.send(req.params.peer, body, reply);
        const lead = acc.leads.get(req.params.peer);
        if (lead) {
            lead.history.push({ at: Date.now(), from: "me", body, intent: "manual" });
            acc.leads.save(lead);
        }
        acc.chat.refreshSoon();
    }),
);

// Pause AI / Resume AI for one chat.
app.post(
    "/api/accounts/:id/chat/:peer/ai",
    handle(async (req) => {
        const acc = account(req);
        const { on, username, answers } = req.body ?? {};
        const name = String(username ?? acc.leads.get(req.params.peer)?.username ?? "").trim();
        if (!name) throw new Error("Missing username");
        if (answers !== undefined && answers !== null) {
            const valid = typeof answers.details === "boolean" && typeof answers.completed === "boolean" && (answers.package === null || (Number.isInteger(answers.package) && answers.package in PACKAGES));
            if (!valid) throw new Error("Bad answers");
        }
        const lead = on ? await acc.chat.resumeAI(req.params.peer, name, answers ?? null) : await acc.chat.pauseAI(req.params.peer, name);
        return { ok: true, lead: { stage: lead.stage, note: lead.note, aiPaused: lead.aiPaused, package: lead.package ?? null } };
    }),
);

// Deleting your own messages (one, or several selected at once). Lagos Life message ids are short hex strings.
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
app.post(
    "/api/accounts/:id/chat/:peer/delete",
    handle(async (req) => {
        const ids = req.body?.ids;
        if (!Array.isArray(ids) || !ids.length) throw new Error("Pick a message to delete");
        if (ids.length > 50) throw new Error("Delete at most 50 messages at a time");
        if (!ids.every((id) => typeof id === "string" && MESSAGE_ID.test(id))) throw new Error("Bad message id");
        return { ok: true, ...(await account(req).deleteMessages(req.params.peer, [...new Set(ids)])) };
    }),
);

// Editing one of your own messages.
app.post(
    "/api/accounts/:id/chat/:peer/edit",
    handle(async (req) => {
        const id = String(req.body?.id ?? "");
        const body = String(req.body?.body ?? "").trim();
        if (!MESSAGE_ID.test(id)) throw new Error("Bad message id");
        if (!body) throw new Error("Type the new text (or delete the message instead)");
        if (body.length > 2000) throw new Error("That message is too long");
        await account(req).editMessage(req.params.peer, id, body);
        return { ok: true };
    }),
);

// The "Block" button in a chat (the page asks "are you sure?" first).
app.post(
    "/api/accounts/:id/chat/:peer/block",
    handle(async (req) => {
        const acc = account(req);
        const peer = String(req.params.peer);
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(peer)) throw new Error("That chat can't be blocked");
        if (acc.isOwnAccount(peer)) throw new Error("That's one of your own LLCU accounts");
        await acc.chat.blockPerson(peer, String(req.body?.username ?? "").trim() || peer);
        return { ok: true };
    }),
);

// Manual "Send coins".
app.post(
    "/api/accounts/:id/chat/:peer/coins",
    handle((req) => {
        const acc = account(req);
        const username = String(req.body?.username ?? "").trim() || req.params.peer;
        return { ok: true, ...acc.sendCoins(req.params.peer, username, req.body?.amount) };
    }),
);

// Find a player to start a new chat with.
app.get(
    "/api/accounts/:id/players",
    handle(async (req) => {
        const q = String(req.query.q ?? "").trim();
        if (q.length < 2) return { players: [] };
        const players = await account(req).client.searchPlayers(q);
        return { players: players.slice(0, 15).map((p) => ({ id: p.id, username: p.username, name: p.name ?? null })) };
    }),
);

// ---- jobs ----

// The sidebar's "Start all jobs" / "Stop all jobs": every logged-in account at once.
app.post(
    "/api/jobs/start-all",
    handle(() => {
        const started = registry.all().filter((acc) => !acc.doc.loggedOut && !(acc.jobs.running && !acc.jobs.stopping));
        for (const acc of started) acc.jobs.start();
        return { ok: true, started: started.length };
    }),
);
app.post(
    "/api/jobs/stop-all",
    handle(() => {
        const stopped = registry.all().filter((acc) => acc.jobs.running && !acc.jobs.stopping);
        for (const acc of stopped) acc.jobs.stop();
        return { ok: true, stopped: stopped.length };
    }),
);

app.get("/api/accounts/:id/jobs", handle((req) => ({ ...account(req).jobs.status(), logs: account(req).logs.slice(-150) })));
app.post("/api/accounts/:id/jobs/settings", handle((req) => ({ ok: true, settings: account(req).jobs.saveSettings(req.body ?? {}) })));
app.post("/api/accounts/:id/jobs/start", handle((req) => account(req).jobs.start()));
app.post("/api/accounts/:id/jobs/stop", handle((req) => account(req).jobs.stop()));
app.post("/api/accounts/:id/jobs/post", handle(async (req) => ({ ok: true, id: await account(req).jobs.postNow() })));
app.post("/api/accounts/:id/jobs/cancel", handle((req) => account(req).jobs.cancel(String(req.body?.id ?? ""))));
app.post("/api/accounts/:id/jobs/refresh", handle(async (req) => ({ ok: true, jobs: await account(req).jobs.refresh() })));

// Unknown API paths.
app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

// ---- start ----

await connectDb();
await query("DELETE FROM sessions WHERE expires < now()"); // old logins
await loadSettings();
await loadAccounts();
const server = app.listen(PORT, HOST, () => log(`LLCU on http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`));

// Render / Railway stop the app with SIGTERM before a redeploy: stop the loops, let saves finish.
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => {
        log(`${signal}: shutting down`);
        for (const acc of registry.all()) acc.stop();
        closeAll();
        server.close();
        setTimeout(() => process.exit(0), 1_500);
    });
}
