// One-time import of old records into LLCU's MongoDB, so returning customers are recognised and
// nobody is pitched or paid twice.
//
//   npm run import-ll-auto -- --account kojicash \
//       --llauto ../LL-AUTO/bot/data/kojicash \
//       --sell ../LL-AUTO-SELL/data/kojicash
//
// --account  the Lagos Life username. Add it in LLCU first (so its id is known).
// --llauto   an LL-AUTO data folder (leads.json, payments.json). Optional.
// --sell     an LL-AUTO-SELL data folder (messaged.json). Optional.
// --force    overwrite chats that already exist in LLCU (normally they're skipped).
//
// Needs DATABASE_URL (and DATABASE_SSL=true if your database needs it), e.g. in a .env file next to package.json.
// Safe to run twice: existing records are skipped.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BILLION } from "../lib/config.js";
import { connectDb, loadAll, makeSaver, query } from "../lib/db.js";

const args = process.argv.slice(2);
const arg = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
};
const username = arg("account");
const llautoDir = arg("llauto");
const sellDir = arg("sell");
const force = args.includes("--force");

if (!username || (!llautoDir && !sellDir)) {
    console.log("Usage: npm run import-ll-auto -- --account <username> [--llauto <LL-AUTO data folder>] [--sell <LL-AUTO-SELL data folder>] [--force]");
    process.exit(1);
}

const readJson = (dir, file) => {
    const path = join(dir, file);
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
};

// Old LL-AUTO stages -> LLCU stages. Old scripted steps all mean "talking" now.
const STAGE = {
    chatting: "chatting",
    sending_rest: "sending_rest",
    completed: "completed",
    needs_attention: "needs_attention",
    ignored: "ignored",
    expired: "expired",
    blocked: "blocked",
    declined: "expired",
    pitching: "pitching",
};

await connectDb();
const [account] = await loadAll("accounts", "WHERE lower(data->>'username') = lower($1)", [username]);
if (!account) {
    console.error(`No account "${username}" in LLCU yet. Add it on the website first, then run this again.`);
    process.exit(1);
}
const accId = account._id;
const saveLead = makeSaver("leads", (lead) => ({ account: lead.account }));
const now = Date.now();
let added = 0;
let skipped = 0;

async function put(lead) {
    const { rowCount: exists } = await query("SELECT 1 FROM leads WHERE id = $1", [lead._id]);
    if (exists && !force) return skipped++;
    await saveLead(lead);
    added++;
}

// ---- LL-AUTO leads ----
if (llautoDir) {
    const old = readJson(llautoDir, "leads.json") ?? {};
    for (const [peer, l] of Object.entries(old)) {
        const stage = STAGE[l.stage] ?? "chatting";
        const open = stage !== "completed";
        await put({
            _id: `${accId}:${peer}`,
            account: accId,
            peer,
            username: l.username,
            stage,
            source: l.source ?? "job",
            // Messages from before the import are not answered by the AI (it would reply to old chats).
            lastAt: Math.max(l.lastAt ?? 0, now),
            createdAt: l.pitchStartedAt ?? l.updatedAt ?? now,
            updatedAt: l.updatedAt ?? now,
            sent: { pitch: l.sent?.pitch ?? 0, details: l.sent?.details ?? 0 },
            aiPaused: l.aiPaused ?? null,
            note: l.note ?? null,
            ignoredUntil: l.ignoredUntil ?? undefined,
            package: l.package ?? undefined,
            // Someone who got the old 10B starter mid-order: it's taken off what they're sent.
            credit: open && l.transfer === "sent" ? (l.credit ?? 10 * BILLION) : undefined,
            detailsAt: l.detailsAt ?? undefined,
            detailsResentAt: l.detailsResentAt ?? undefined,
            payer: l.payer ?? undefined,
            paymentEmail: l.paymentEmail ?? undefined,
            claimAt: l.claimAt ?? undefined,
            checks: l.checks ?? undefined,
            restSent: l.restSent ?? undefined,
            completedAt: l.completedAt ?? undefined,
            orders: l.orders ?? [],
            aiCalls: open ? (l.aiCalls ?? 0) : 0,
            helpSentAt: l.helpSentAt ?? undefined,
            blockedAt: l.blockedAt ?? undefined,
            history: (l.history ?? []).slice(-300).map((m) => ({ at: m.at, from: m.from, body: String(m.body ?? ""), ...(m.intent && { intent: m.intent }), ...(m.social && { social: true }) })),
        });
    }
    console.log(`LL-AUTO leads: ${Object.keys(old).length} found`);

    // Kuda alerts already used: never usable again, on any account.
    const used = readJson(llautoDir, "payments.json")?.used ?? {};
    let alerts = 0;
    for (const [emailId, peer] of Object.entries(used)) {
        const { rowCount } = await query(
            "INSERT INTO payments (id, account, peer, data) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING",
            [emailId, accId, peer, JSON.stringify({ imported: true, at: now })],
        );
        alerts += rowCount; // 0 when it was already there
    }
    console.log(`used payment alerts imported: ${alerts}`);
}

// ---- LL-AUTO-SELL "messaged" list: people already pitched ----
if (sellDir) {
    const people = readJson(sellDir, "messaged.json")?.people ?? {};
    for (const [peer, p] of Object.entries(people)) {
        await put({
            _id: `${accId}:${peer}`,
            account: accId,
            peer,
            username: p.username,
            stage: "chatting",
            source: "job",
            lastAt: now,
            createdAt: p.firstSeen ?? now,
            pitchStartedAt: p.firstSeen ?? now,
            updatedAt: p.at ?? p.firstSeen ?? now,
            sent: { pitch: p.sent ?? 0, details: 0 },
            aiPaused: null,
            note: null,
            orders: [],
            history: [],
        });
    }
    console.log(`LL-AUTO-SELL people: ${Object.keys(people).length} found`);
}

console.log(`\nDone for ${account.username}: ${added} chat(s) imported, ${skipped} skipped (already in LLCU${force ? "" : "; use --force to overwrite"}).`);
console.log("Restart LLCU so it loads them.");
process.exit(0);
