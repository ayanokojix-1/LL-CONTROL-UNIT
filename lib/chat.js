import { INBOX_POLL_MS, LEAD_TTL_MS, PACKAGES, REPLY_DELAY_MAX_MS, REPLY_DELAY_MIN_MS, REPLY_MAX_WAIT_MS, sizeLabel } from "./config.js";
import { agentTurn, aiBusy } from "./ai/turn.js";
import { broadcast } from "./events.js";
import { leadSummary } from "./leads.js";
import { earlierChat, markBlocked, peekReplies, recordYours } from "./messaging.js";
import { beginNewOrder, checkPayment, sendRest } from "./payments.js";
import { aiReady, isIgnored, keyFor } from "./settings.js";
import { delay, randomBetween } from "./util.js";

// One account's chat engine. Two loops that never wait on each other:
//
//   inbox loop (every 8s, sooner when the live connection hints something happened)
//     reads the inbox list, tells open pages about new messages (notifications + chat list)
//
//   AI loop (every 15s)
//     - always: finishes paying out an order whose payment was confirmed
//     - when the AI is on: answers new messages, runs due payment rechecks
//     (ported from LL-AUTO's chat/chat.js)

const AI_POLL_MS = 15_000;

// Chats the AI loop looks at.
const WATCHED = ["chatting", "sending_rest", "completed"];
// They went quiet / were ignored for begging, and are writing again: talk to them again.
// Never revived: "blocked", "needs_attention" (yours), "pitching" (picked up once the pitch is done).
const REVIVE = ["expired", "ignored"];

// One message, as the page gets it (from the messages list, or pushed live).
export const slimMessage = (m) => ({
    id: m.id,
    at: m.at,
    mine: !!m.mine,
    body: String(m.body ?? ""),
    social: !!m.social,
    seen: !!m.seen,
    money: m.money?.amount ?? null,
    reply: m.reply ? { id: m.reply.id ?? null, body: String(m.reply.body ?? ""), mine: !!m.reply.mine } : null,
});

// The inbox entry, without the avatar details the page doesn't need.
const slimThread = (t) => ({ id: t.id, username: t.username, name: t.name, at: t.at, unread: t.unread ?? 0, last: t.last ?? null, online: !!t.online, req: !!t.req });

export class Chat {
    constructor(acc) {
        this.acc = acc;
        this.threads = []; // the latest inbox list
        this.threadsLoaded = false;
        this.signature = "";
        this.running = false;
        this.wakeInbox = null;
        this.lastHint = 0;
        this.blockedIds = new Set(); // people you blocked: never shown in the chat list
        this.blockedLoadedAt = 0;
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.inboxLoop();
        this.aiLoop();
        // The live connection tells us when *something* happens: check the inbox soon (at most every 1.5s).
        this.acc.live.on("event", () => {
            if (Date.now() - this.lastHint < 1_500) return;
            this.lastHint = Date.now();
            setTimeout(() => this.wakeInbox?.(), 800);
        });
        // A new message, pushed by Lagos Life the moment it's sent: straight to open pages, so the open
        // chat shows it at once (no waiting for the inbox + chat reloads). If it can't be read, the
        // page just reloads that chat.
        // Kinds (from the game's code): "chat" = a normal message, "social" = a game note ("sent you ₦…"),
        // "security" = a login alert (not part of any chat). Others (invites, treats…) just reload the chat.
        this.acc.live.on("message", (m) => {
            if (m.kind === "security") return;
            const mine = typeof m.mine === "boolean" ? m.mine : m.fromId === this.acc.id;
            const peer = mine ? m.toId : m.fromId;
            if (typeof peer !== "string" || !peer || this.blockedIds.has(peer)) return;
            const usable = ["chat", "social", undefined].includes(m.kind) && typeof m.id === "string" && Number.isFinite(m.at) && typeof m.body === "string";
            if (usable) broadcast("message", { account: this.acc.id, peer, message: slimMessage({ ...m, mine, social: m.social ?? m.kind === "social" }) });
            else this.chatChanged(peer);
        });
        // Someone typing to this account: shown as "typing…" on open pages (the AI also waits for them).
        this.acc.live.on("typing", ({ id, on }) => {
            if (!this.blockedIds.has(id)) broadcast("typing", { account: this.acc.id, peer: id, on });
        });
    }

    stop() {
        this.running = false;
        this.wakeInbox?.();
    }

    // Is the AI allowed to talk for this account right now?
    aiActive() {
        return aiReady(this.acc.doc) && this.acc.doc.aiEnabled !== false && !this.acc.doc.loggedOut;
    }

    // ---- inbox loop ----

    async inboxLoop() {
        while (this.running) {
            if (!this.acc.doc.loggedOut) {
                try {
                    await this.pollInbox();
                } catch (err) {
                    this.acc.handleError(err, "reading the inbox");
                }
            }
            await Promise.race([delay(INBOX_POLL_MS), new Promise((r) => (this.wakeInbox = r))]);
            this.wakeInbox = null;
        }
    }

    // Something was sent / changed in the chat with `peer` (by you, the AI or the jobs): pages with
    // that chat open reload it.
    chatChanged(peer) {
        broadcast("chat", { account: this.acc.id, peer });
    }

    // Call after sending a message from the page, so the list updates at once.
    refreshSoon() {
        setTimeout(() => this.wakeInbox?.(), 300);
    }

    async pollInbox() {
        await this.loadBlocked();
        // People you blocked are left out, in case Lagos Life still lists their chat.
        const threads = (await this.acc.client.inbox()).map(slimThread).filter((t) => !this.blockedIds.has(t.id));
        const before = new Map(this.threads.map((t) => [t.id, t]));
        // New message from them = their thread moved forward and the last message isn't ours.
        // (Nothing is announced on the first read after a start, or everything would ring at once.)
        if (this.threadsLoaded) {
            for (const t of threads) {
                const old = before.get(t.id);
                if (t.last && !t.last.mine && t.at && (!old || t.at > old.at)) {
                    broadcast("notify", { account: this.acc.id, accountName: this.acc.username, peer: t.id, username: t.username, body: String(t.last.body ?? "").slice(0, 140) });
                }
            }
        }
        this.threads = threads;
        this.threadsLoaded = true;
        const signature = JSON.stringify(threads);
        if (signature !== this.signature) {
            this.signature = signature;
            broadcast("threads", { account: this.acc.id, threads: this.threadsForPage() });
        }
    }

    // Who you've blocked, read from Lagos Life at start and every 10 minutes (so blocks made in the
    // game itself are picked up too). If it can't be read, the last known list is kept.
    async loadBlocked() {
        if (Date.now() - this.blockedLoadedAt < 10 * 60_000) return;
        this.blockedLoadedAt = Date.now();
        try {
            this.blockedIds = new Set((await this.acc.client.blockedList()).map((p) => p.id));
        } catch (err) {
            if (err.code === "AUTH") throw err;
            this.acc.log(`reading the blocked list failed: ${err.message}`);
        }
    }

    // The "Block" button in a chat: blocks them in Lagos Life, takes their chat off the list,
    // and the AI never writes to them again.
    async blockPerson(peer, username) {
        await this.acc.client.block(peer, true);
        this.blockedIds.add(peer);
        const lead = this.acc.leads.get(peer);
        if (lead) {
            lead.blockedByYou = Date.now();
            lead.replyDue = null;
            lead.pendingEvent = null;
            await this.acc.leads.setStage(lead, "blocked", "you blocked them");
        }
        this.acc.log(`you blocked ${lead?.username ?? username}`);
        this.threads = this.threads.filter((t) => t.id !== peer);
        this.signature = JSON.stringify(this.threads);
        broadcast("threads", { account: this.acc.id, threads: this.threadsForPage() });
    }

    // The chat list for the page: each thread with the AI's state for it.
    threadsForPage() {
        return this.threads.map((t) => ({ ...t, lead: leadSummary(this.acc.leads.get(t.id)) }));
    }

    // ---- AI loop ----

    async aiLoop() {
        while (this.running) {
            if (!this.acc.doc.loggedOut) {
                try {
                    await this.aiCycle();
                } catch (err) {
                    this.acc.handleError(err, "the AI cycle");
                }
            }
            await delay(AI_POLL_MS);
        }
    }

    // When the AI is switched on for this account, it only takes NEW conversations from that moment
    // (so it doesn't suddenly answer everyone who wrote while it was off). Saved, so a restart doesn't reset it.
    noteAiSwitch(active) {
        const doc = this.acc.doc;
        if (Boolean(doc.aiActive) === active) return;
        doc.aiActive = active;
        if (active) doc.aiSince = Date.now();
        this.acc.save();
        this.acc.log(active ? "AI is on for this account" : "AI is off for this account");
    }

    async aiCycle() {
        const active = this.aiActive();
        this.noteAiSwitch(active);
        const leads = this.acc.leads;

        // Money already owed is always paid out, even with the AI off.
        for (const lead of leads.all().filter((l) => l.stage === "sending_rest")) {
            await this.safely(lead, async () => {
                await sendRest(this.acc, lead);
                if (lead.stage === "completed" && active && !lead.aiPaused) {
                    lead.pendingEvent = "Their coins were just delivered. Tell the customer it's confirmed and sent.";
                    leads.save(lead);
                }
            });
        }
        if (!active || !this.threadsLoaded) return;

        const news = await this.chatsWithNews();
        for (const lead of leads.all().filter((l) => WATCHED.includes(l.stage) && !isIgnored(l.username))) {
            if (!this.running || this.acc.doc.loggedOut) return;
            await this.safely(lead, () => this.advance(lead, news.has(lead.peer)));
            if (news.has(lead.peer)) await delay(500);
        }
    }

    // Runs one chat's step; one chat failing never stops the others.
    async safely(lead, fn) {
        try {
            await fn();
        } catch (err) {
            if (err.code === "BLOCKED") return markBlocked(this.acc, lead);
            if (err.code === "AUTH") throw err; // the whole account is logged out
            this.acc.log(`chat with ${lead.username} failed: ${err.message} (retrying next cycle)`);
        }
    }

    // Ids of chats where they wrote something the AI hasn't handled (and should).
    async chatsWithNews() {
        const news = new Set();
        const leads = this.acc.leads;
        for (const t of this.threads) {
            if (t.last?.mine || !t.at) continue; // we (or you) spoke last
            if (isIgnored(t.username) || this.acc.isOwnAccount(t.id)) continue;
            const lead = leads.get(t.id);
            try {
                if (!lead) {
                    if (t.at <= (this.acc.doc.aiSince ?? Date.now())) continue; // from before the AI was on
                    await this.adopt(t);
                } else if (t.at <= lead.lastAt) continue;
                else if (REVIVE.includes(lead.stage) && !this.revive(lead)) continue;
                news.add(t.id);
            } catch (err) {
                if (err.code === "AUTH") throw err;
                this.acc.log(`reading ${t.username} failed: ${err.message} (retrying next cycle)`);
            }
        }
        return news;
    }

    // Someone the AI has never handled wrote after it was switched on: a new conversation.
    async adopt(thread) {
        const { history, lastAt } = await earlierChat(this.acc, thread.id, this.acc.doc.aiSince ?? Date.now());
        if (this.acc.leads.get(thread.id)) return; // the jobs loop got to them meanwhile
        this.acc.leads.create(thread.id, thread.username, "chatting", { lastAt, history, source: "dm" });
        this.acc.log(`new conversation: ${thread.username}${history.length ? ` (${history.length} earlier messages loaded)` : ""}`);
    }

    revive(lead) {
        if (lead.stage === "ignored" && Date.now() < (lead.ignoredUntil ?? 0)) return false;
        lead.ignoredUntil = null;
        this.acc.log(`${lead.username} is back (was ${lead.stage})`);
        this.acc.leads.setStage(lead, "chatting");
        return true;
    }

    // One chat's step. `news`: the inbox shows a message from them that hasn't been handled.
    async advance(lead, news) {
        if (lead.aiPaused) return; // you paused the AI for them
        if (lead.recheckAt && Date.now() >= lead.recheckAt) await this.scheduledRecheck(lead);
        if (!WATCHED.includes(lead.stage)) return; // e.g. the recheck handed them to you
        if (!news && !lead.pendingEvent) return this.expireIfQuiet(lead);
        if (aiBusy(keyFor(this.acc.doc))) return; // Gemini limit for this key: their message stays unread and is picked up next cycle
        const inbox = await this.readInbox(lead);
        const event = lead.pendingEvent ?? null;
        if (!inbox && !event) return;
        lead.pendingEvent = null;
        await agentTurn(this.acc, lead, { fresh: inbox?.fresh ?? [], event, commit: () => inbox && (lead.lastAt = inbox.head) });
    }

    expireIfQuiet(lead) {
        if (lead.stage === "chatting" && Date.now() - lead.updatedAt > LEAD_TTL_MS) this.acc.leads.setStage(lead, "expired");
    }

    // -> { fresh, head } when it's time to answer, else null (ported from LL-AUTO's agent/inbox.js).
    // The wait is picked once per "newest message" and saved, so a restart doesn't re-roll it, and a
    // newer text from them moves the reply later (up to REPLY_MAX_WAIT_MS after their first one).
    async readInbox(lead) {
        const { fresh, yours, head } = await peekReplies(this.acc, lead, this.acc.doc.aiSince);
        if (yours.length) recordYours(this.acc, lead, yours);
        if (!fresh.length) {
            lead.lastAt = head;
            lead.replyDue = null;
            this.acc.leads.save(lead);
            return null;
        }
        const newest = fresh.at(-1).at;
        const deadline = fresh[0].at + REPLY_MAX_WAIT_MS;
        if (lead.replyDue?.for !== newest) {
            lead.replyDue = { for: newest, at: Math.min(newest + randomBetween(REPLY_DELAY_MIN_MS, REPLY_DELAY_MAX_MS), deadline) };
            this.acc.leads.save(lead);
        }
        if (Date.now() < lead.replyDue.at) return null;
        // They're still typing: let them finish (up to the deadline).
        if (this.acc.live.isTyping(lead.peer) && Date.now() < deadline) return null;
        lead.replyDue = null;
        return { fresh, head };
    }

    // A due recheck runs here, in code: no model call. Nothing found -> stay quiet until the next one.
    // Anything else (delivered, wrong amount, gave up) is handed to the model to tell them.
    async scheduledRecheck(lead) {
        lead.recheckAt = null;
        if (!lead.payer?.nameTokens?.length || !lead.package) return this.acc.leads.save(lead);
        const r = await checkPayment(this.acc, lead, { pkg: lead.package, fullName: lead.payer.nameTokens.join(" ") });
        this.acc.log(`payment recheck for ${lead.username} -> ${r.status}`);
        if (lead.stage === "needs_attention") return;
        if (["not_found_yet", "mailbox_unavailable", "too_soon"].includes(r.status)) return this.acc.leads.save(lead);
        lead.pendingEvent = `Result of the automatic payment recheck: ${JSON.stringify(r)}. Tell the customer what this means for them.`;
        this.acc.leads.save(lead);
    }

    // ---- Pause / Resume AI for one chat (the buttons in the chat header) ----

    async pauseAI(peer, username) {
        const lead = this.acc.leads.get(peer) ?? this.acc.leads.create(peer, username, "chatting", { lastAt: Date.now(), source: "dm" });
        lead.aiPaused = { at: Date.now(), by: "page" };
        lead.replyDue = null;
        await this.acc.leads.save(lead);
        this.acc.log(`${lead.username}: AI paused`);
        return lead;
    }

    // `answers` (optional): what you did by hand while it was paused, so the AI carries on from there.
    //   { details: bool, package: number | null, completed: bool }
    async resumeAI(peer, username, answers) {
        const lead = this.acc.leads.get(peer) ?? this.acc.leads.create(peer, username, "chatting", { lastAt: Date.now(), source: "dm" });
        let done = "";
        if (answers) done = await this.applyAnswers(lead, answers);
        if (["needs_attention", "ignored", "expired", "blocked"].includes(lead.stage)) await this.acc.leads.setStage(lead, "chatting");
        lead.note = null;
        lead.aiPaused = null;
        lead.replyDue = null;
        lead.pendingEvent =
            "The owner of this account was handling this chat personally and has now handed it back to you. Read the whole conversation, including what the owner told them (marked as you)." +
            (done ? ` The owner says: ${done} The facts above are already updated to match; carry on from there and don't redo anything already done.` : "") +
            " If the customer is waiting for an answer, reply. If nothing is waiting, write nothing.";
        await this.acc.leads.save(lead);
        this.acc.log(`${lead.username}: AI resumed${done ? ` (${done})` : ""}`);
        return lead;
    }

    async applyAnswers(lead, a) {
        if (a.completed) {
            if (a.package) lead.package = a.package;
            lead.completedAt = Date.now();
            await this.acc.leads.setStage(lead, "completed");
            return `the order${lead.package ? ` (${sizeLabel(lead.package)})` : ""} is completed and fully delivered.`;
        }
        if (lead.stage === "completed") await beginNewOrder(this.acc, lead); // a new order is under way
        lead.package = a.package ?? undefined;
        if (a.details) lead.detailsAt ??= Date.now();
        else lead.detailsAt = undefined;
        return [
            a.details ? "the account details have been sent." : "the account details have NOT been sent.",
            lead.package ? `they picked ${sizeLabel(lead.package)} (₦${PACKAGES[lead.package]}).` : "they haven't picked a size yet.",
            "the order is not completed yet.",
        ].join(" ");
    }
}

// What a page needs to show for one chat's AI state, sent whenever a lead is saved.
export const announceLead = (acc, lead) => broadcast("lead", { account: acc.id, peer: lead.peer, lead: leadSummary(lead) });
