import { loadAll, makeSaver, query } from "./db.js";

// A "lead" is what the app remembers about one conversation of one account: where the order is,
// what the AI may do, and the chat history the AI reads.
//
// lead = {
//   _id: "<accountId>:<personId>", account, peer (their id), username,
//   stage,                 see STAGES below
//   source: "job" | "dm",  applied to our job post, or messaged us first
//   lastAt,                time of the newest message from them that has been handled
//   sent: { pitch, details },  messages delivered per step (to resume after a crash)
//   aiPaused: null | { at, by },   Pause AI: the AI stays silent until Resume AI
//   note,                  why a chat needs you
//   package, detailsAt, payer, paymentEmail, claimAt, checks, recheckAt, restSent, credit, completedAt, ...
//   orders: [{ package, completedAt, amount }],   earlier completed orders
//   history: [{ at, from: "me" | "them", body, intent?, social? }]
// }
//
// STAGES
//   pitching         the job pitch is being sent
//   chatting         normal conversation (the AI answers unless paused)
//   sending_rest     payment confirmed, coins are going out
//   completed        order delivered (a new message can start a new order)
//   needs_attention  "Needs you": handed to you, the AI stays quiet
//   ignored          the AI stopped replying for 24h (begging / abuse)
//   expired          quiet for 48h (revived if they write again)
//   blocked          they blocked this account

export const HISTORY_LIMIT = 300; // keep documents small (free database plans are small)

const saveDoc = makeSaver("leads", (lead) => ({ account: lead.account }));

export class Leads {
    // onChange(lead) is called after every save, so open pages can be told.
    constructor(accountId, onChange = () => {}) {
        this.accountId = accountId;
        this.onChange = onChange;
        this.byPeer = new Map(); // person id -> lead
    }

    async load() {
        for (const lead of await loadAll("leads", "WHERE account = $1", [this.accountId])) this.byPeer.set(lead.peer, lead);
        return this;
    }

    get(peer) {
        return this.byPeer.get(peer);
    }

    all() {
        return [...this.byPeer.values()];
    }

    findByUsername(username) {
        const name = String(username).replace(/^@/, "").toLowerCase();
        return this.all().find((l) => l.username?.toLowerCase() === name);
    }

    create(peer, username, stage, extra = {}) {
        const lead = {
            _id: `${this.accountId}:${peer}`,
            account: this.accountId,
            peer,
            username,
            stage,
            source: "dm",
            lastAt: 0,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            sent: { pitch: 0, details: 0 },
            aiPaused: null,
            note: null,
            orders: [],
            history: [],
            ...extra,
        };
        this.byPeer.set(peer, lead);
        this.save(lead);
        return lead;
    }

    // Returns a promise: `await` it before anything that must survive a crash.
    save(lead) {
        if (this.closed) return Promise.resolve(); // the account was removed
        if (lead.history.length > HISTORY_LIMIT) lead.history.splice(0, lead.history.length - HISTORY_LIMIT);
        this.onChange(lead);
        return saveDoc(lead);
    }

    setStage(lead, stage, note = null) {
        lead.stage = stage;
        lead.note = note;
        lead.updatedAt = Date.now();
        return this.save(lead);
    }

    async removeAll() {
        this.closed = true;
        await query("DELETE FROM leads WHERE account = $1", [this.accountId]);
        this.byPeer.clear();
    }
}

// What the page shows about a lead (the full history stays on the server).
export function leadSummary(lead) {
    if (!lead) return null;
    return {
        peer: lead.peer,
        username: lead.username,
        stage: lead.stage,
        source: lead.source,
        note: lead.note,
        aiPaused: lead.aiPaused,
        package: lead.package ?? null,
        detailsSent: Boolean(lead.detailsAt) && lead.stage !== "completed",
        orders: (lead.orders?.length ?? 0) + (lead.stage === "completed" ? 1 : 0),
        paid: (lead.orders ?? []).reduce((sum, o) => sum + (o.amount ?? 0), 0) + (lead.paymentEmail?.amount ?? 0),
        updatedAt: lead.updatedAt,
    };
}
