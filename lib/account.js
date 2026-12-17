import { Chat, announceLead } from "./chat.js";
import { BALANCE_EVERY_MS } from "./config.js";
import { makeSaver, query } from "./db.js";
import { broadcast } from "./events.js";
import { Jobs } from "./jobs.js";
import { LagosClient } from "./lagos/client.js";
import { Live } from "./lagos/live.js";
import { Money, formatAmount, parseAmount } from "./lagos/money.js";
import { Leads } from "./leads.js";
import { mailboxReady, waitForCode } from "./mail.js";
import { delay, log, mask } from "./util.js";

const MAX_MSG_MARKS = 2000; // deleted / edited messages remembered per account

// One logged-in Lagos Life account: its client, live connection, money, chats, jobs and log.
//
// Saved in the database (table "accounts"):
// {
//   _id: Lagos Life user id, username, name,
//   auth: { ll_session, ll_pass },          login cookies (never sent to the page)
//   pin,                                    transfer PIN (never sent to the page)
//   llMail: { host, user, password },       this account's mailbox, for two-step codes
//   aiEnabled,                              AI on/off for this account
//   aiActive, aiSince,                      when the AI last switched on (see chat.js)
//   jobs, jobState,                         the Jobs tab (see jobs.js)
//   loggedOut,                              Lagos Life ended the session: log in again
//   addedAt, position                       sidebar order
// }

const saveDoc = makeSaver("accounts");

export class Account {
    constructor(doc, registry) {
        this.doc = doc;
        this.registry = registry;
        this.logs = [];
        this.transfers = new Map(); // person id -> a manual "Send coins" in progress
        this.client = new LagosClient(doc.auth, {
            // A two-step verification hands out new cookies: keep them.
            onAuthChange: (auth) => {
                this.doc.auth = auth;
                this.save();
            },
        });
        this.live = new Live(this.client);
        this.money = new Money(this.client, {
            getPin: () => this.doc.pin,
            getCode: (after) => waitForCode(this.doc.llMail, { after }),
            log: (msg) => this.log(msg),
            // After coins go out: re-read the balance, and show the "sent you ₦…" note in open chats.
            onSent: (to) => {
                this.refreshBalanceSoon();
                this.chat.chatChanged(to);
            },
        });
        this.balance = null; // { amount, at }: the coin balance, read from the game save
        this.leads = new Leads(doc._id, (lead) => announceLead(this, lead));
        this.chat = new Chat(this);
        this.jobs = new Jobs(this);
    }

    get id() {
        return this.doc._id;
    }
    get username() {
        return this.doc.username;
    }

    save() {
        if (this.removed) return Promise.resolve(); // never bring back a removed account
        return saveDoc(this.doc);
    }

    log(msg) {
        const line = `[${new Date().toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos" })}] ${msg}`;
        this.logs.push(line);
        if (this.logs.length > 300) this.logs.shift();
        log(`${this.username}: ${msg}`);
    }

    isOwnAccount(id) {
        return this.registry.has(id);
    }

    async start() {
        await this.leads.load();
        if (!this.doc.loggedOut) this.live.start();
        this.chat.start();
        this.refreshBalance();
        this.balanceTimer = setInterval(() => this.refreshBalance(), BALANCE_EVERY_MS);
        if (this.jobs.settings.running && !this.doc.loggedOut) {
            this.log("Server restarted, jobs resuming");
            this.jobs.start();
        }
    }

    // Stops every loop (server shutdown / account removed). Saved settings are left as they are.
    stop() {
        clearInterval(this.balanceTimer);
        clearTimeout(this.balanceSoon);
        this.chat.stop();
        this.jobs.halt();
        this.live.stop();
    }

    // Any loop that hits an error passes it here. A logged-out account stops working until you log in again.
    handleError(err, where) {
        if (err.code !== "AUTH") return this.log(`${where} failed: ${err.message}`);
        if (this.doc.loggedOut) return;
        this.doc.loggedOut = true;
        this.save();
        this.live.stop();
        this.log("⛔ Lagos Life logged this account out. Log in again from the sidebar.");
        broadcast("account", { account: this.id });
        broadcast("notify", { account: this.id, accountName: this.username, kind: "logout", body: "Lagos Life logged this account out. Log in again." });
    }

    // Logged in again with fresh cookies (from the sidebar's "Log in again").
    relogin(auth) {
        this.client.auth = auth;
        this.doc.auth = auth;
        this.doc.loggedOut = false;
        this.save();
        this.live.stop();
        this.live.start();
        this.log("Logged in again");
        broadcast("account", { account: this.id });
        this.refreshBalance();
    }

    // ---- coin balance (shown in the sidebar and the account header) ----

    // Reads the balance; open pages are told when it changed. A failed read keeps the last known one.
    async refreshBalance() {
        if (this.doc.loggedOut || this.removed) return;
        try {
            const amount = await this.client.balance();
            const changed = this.balance?.amount !== amount;
            this.balance = { amount, at: Date.now() };
            this.balanceFailed = false;
            if (changed) broadcast("account", { account: this.id });
        } catch (err) {
            if (err.code === "AUTH") return this.handleError(err, "reading the balance");
            if (!this.balanceFailed) this.log(`reading the balance failed: ${err.message}`); // logged once, not every time
            this.balanceFailed = true;
        }
    }

    // After coins go out: one read a few seconds later (several transfers in a row share it).
    refreshBalanceSoon() {
        clearTimeout(this.balanceSoon);
        this.balanceSoon = setTimeout(() => this.refreshBalance(), 3_000);
    }

    // A chat that needs you: a notification on every open page.
    notifyNeedsYou(lead, reason) {
        broadcast("notify", { account: this.id, accountName: this.username, peer: lead.peer, username: lead.username, kind: "needs", body: `Needs you: ${reason}`.slice(0, 160) });
    }

    // ---- account settings (the account's Settings tab) ----

    updateSettings({ pin, llMail, aiEnabled, geminiKey, clearGeminiKey }) {
        if (pin !== undefined && pin !== "") {
            if (!/^\d{4,8}$/.test(String(pin))) throw new Error("The PIN must be 4–8 digits");
            this.doc.pin = String(pin);
        }
        if (llMail) {
            const box = { ...(this.doc.llMail ?? {}) };
            if (llMail.host !== undefined) box.host = String(llMail.host).trim() || "imap.gmail.com";
            if (llMail.user !== undefined) box.user = String(llMail.user).trim();
            // A blank password field means "keep the saved one".
            if (llMail.password) box.password = String(llMail.password).replace(/\s+/g, "");
            this.doc.llMail = box;
        }
        if (aiEnabled !== undefined) this.doc.aiEnabled = Boolean(aiEnabled);
        // This account's own Gemini key. Blank = keep the saved one; clearGeminiKey = remove it (AI off).
        if (geminiKey) {
            const key = String(geminiKey).trim();
            // Only a sanity check (no spaces, sensible length): key formats change, so "Test key" is the real check.
            if (!/^\S{20,200}$/.test(key)) throw new Error("That doesn't look like a Gemini API key (it should be one word with no spaces)");
            this.doc.geminiKey = key;
        }
        if (clearGeminiKey) this.doc.geminiKey = "";
        this.save();
        broadcast("account", { account: this.id });
    }

    // ---- manual "Send coins" (the button in a chat) ----

    // Starts sending in the background; progress goes to the page as "transfer" events.
    sendCoins(peer, username, amountText) {
        const amount = parseAmount(amountText);
        if (!amount) throw new Error('Type an amount like 50b, 1T or 10,000');
        if (this.doc.loggedOut) throw new Error("This account is logged out");
        if (!this.doc.pin) throw new Error("Save this account's transfer PIN first (account Settings tab)");
        if (this.transfers.has(peer)) throw new Error("A transfer to this person is already running");
        const label = formatAmount(amount);
        const report = (text, extra = {}) => broadcast("transfer", { account: this.id, peer, text, ...extra });
        this.transfers.set(peer, { amount, sent: 0 });
        this.log(`Send coins: ${label} to ${username}`);
        report(`Sending ${label}…`);
        this.money
            .sendLarge({
                to: peer,
                amount,
                onChunk: (sent, total) => {
                    this.transfers.set(peer, { amount, sent });
                    if (sent < total) report(`Sent ${formatAmount(sent)} of ${label}, next part after the 31s cooldown…`);
                },
            })
            .then(() => {
                this.log(`✓ sent ${label} to ${username}`);
                report(`✓ Sent ${label} to ${username}`, { done: true });
            })
            .catch((err) => {
                const sent = err.sentSoFar ? ` (${formatAmount(err.sentSoFar)} went through before it failed)` : "";
                const maybe = err.ambiguous ? " It may have gone through; check the chat." : "";
                this.log(`✗ sending ${label} to ${username} failed: ${err.message}${sent}`);
                report(`✗ Failed: ${err.message}${sent}.${maybe}`, { done: true, error: true });
                if (err.code === "AUTH") this.handleError(err, "send coins");
            })
            .finally(() => this.transfers.delete(peer));
        return { amount, label };
    }

    // ---- deleting / editing your messages (the message menu in a chat) ----
    // Lagos Life may drop a deleted message from the chat entirely, so LLCU remembers what you deleted
    // and edited (doc.msgMarks: message id -> { peer, at, mine, deletedAt?, editedAt? }), and the chat
    // shows "Message deleted" in its place.

    mark(peer, m, change) {
        const marks = (this.doc.msgMarks ??= {});
        marks[m.id] = { ...marks[m.id], peer, at: m.at, mine: true, ...change };
        const ids = Object.keys(marks);
        for (const id of ids.slice(0, Math.max(0, ids.length - MAX_MSG_MARKS))) delete marks[id]; // oldest first
    }

    // Your own messages in this chat, by id (so nobody else's message can be deleted or edited).
    async ownMessages(peer, ids) {
        const all = await this.client.messages(peer);
        const mine = new Map(all.filter((m) => m.mine && !m.social).map((m) => [m.id, m]));
        for (const id of ids) if (!mine.has(id)) throw new Error("Only your own messages can be deleted or edited (or that message is gone already)");
        return mine;
    }

    // The AI's copy of the chat follows along: a deleted message leaves it, an edited one changes.
    rewriteHistory(peer, oldBody, newBody) {
        const lead = this.leads.get(peer);
        if (!lead) return;
        const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
        const i = lead.history.findLastIndex((h) => h.from === "me" && norm(h.body) === norm(oldBody));
        if (i < 0) return;
        if (newBody === null) lead.history.splice(i, 1);
        else lead.history[i] = { ...lead.history[i], body: newBody };
        this.leads.save(lead);
    }

    // -> { deleted: [ids], failed: [{ id, error }] }. One at a time, a short gap between them.
    async deleteMessages(peer, ids) {
        const mine = await this.ownMessages(peer, ids);
        const deleted = [];
        const failed = [];
        for (const id of ids) {
            if (deleted.length + failed.length) await delay(300);
            try {
                await this.client.deleteMessage(id);
                const m = mine.get(id);
                this.mark(peer, m, { deletedAt: Date.now() });
                this.rewriteHistory(peer, m.body, null);
                deleted.push(id);
            } catch (err) {
                if (err.code === "AUTH") throw err;
                failed.push({ id, error: err.message });
            }
        }
        if (deleted.length) {
            this.save();
            this.chat.chatChanged(peer);
            this.log(`deleted ${deleted.length} message${deleted.length > 1 ? "s" : ""} in a chat`);
        }
        return { deleted, failed };
    }

    async editMessage(peer, id, body) {
        const m = (await this.ownMessages(peer, [id])).get(id);
        await this.client.editMessage(id, body);
        this.mark(peer, m, { editedAt: Date.now() });
        this.rewriteHistory(peer, m.body, body);
        this.save();
        this.chat.chatChanged(peer);
    }

    // Adds the remembered marks to a chat's messages (already slimmed for the page, oldest first):
    // deleted -> { deleted: true, body: "" } (put back in place if Lagos Life dropped it), edited -> { edited: true }.
    applyMarks(peer, messages) {
        const marks = Object.entries(this.doc.msgMarks ?? {}).filter(([, k]) => k.peer === peer);
        if (!marks.length) return messages;
        const byId = new Map(messages.map((m) => [m.id, m]));
        const oldest = messages[0]?.at ?? 0;
        const out = messages.map((m) => {
            const k = this.doc.msgMarks[m.id];
            if (!k || k.peer !== peer) return m;
            if (k.deletedAt) return { ...m, body: "", reply: null, deleted: true };
            return k.editedAt ? { ...m, edited: true } : m;
        });
        // Dropped by Lagos Life: put a placeholder back, unless it's from before the messages shown.
        for (const [id, k] of marks) {
            if (k.deletedAt && !byId.has(id) && k.at >= oldest) out.push({ id, at: k.at, mine: k.mine, body: "", social: false, seen: false, money: null, reply: null, deleted: true });
        }
        return out.sort((a, b) => a.at - b.at);
    }

    // ---- for the page ----

    publicView() {
        return {
            id: this.id,
            username: this.username,
            name: this.doc.name ?? null,
            loggedOut: !!this.doc.loggedOut,
            aiEnabled: this.doc.aiEnabled !== false,
            aiActive: this.chat.aiActive(),
            geminiKey: mask(this.doc.geminiKey, true), // "••••abc" when it has its own key
            pinSet: Boolean(this.doc.pin),
            llMail: { host: this.doc.llMail?.host ?? "imap.gmail.com", user: this.doc.llMail?.user ?? "", password: mask(this.doc.llMail?.password) },
            llMailReady: mailboxReady(this.doc.llMail),
            liveConnected: this.live.connected,
            jobsRunning: this.jobs.running && !this.jobs.stopping, // "Stopping…" already counts as stopped
            needsYou: this.leads.all().filter((l) => l.stage === "needs_attention").length,
            position: this.doc.position ?? 0,
            balance: this.balance?.amount ?? null, // naira; null = not read yet
            balanceAt: this.balance?.at ?? null,
        };
    }

    async remove() {
        this.removed = true;
        this.stop();
        await this.leads.removeAll();
        await query("DELETE FROM accounts WHERE id = $1", [this.id]);
    }
}
