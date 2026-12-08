import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { MAIL_CACHE_MS, MAIL_LOOKBACK_MS, TWOFA_WAIT_MS, VATAR_SENDER } from "./config.js";

// Reads two kinds of email over IMAP (Gmail: imap.gmail.com + an app password). Read-only:
// nothing is ever marked, moved or deleted. (Ported from LL-AUTO's bot/mail/gmail.js.)
//   - Kuda "Transaction Notification" alerts, from the shared bank mailbox (global Settings)
//   - Lagos Life two-step codes, from each account's own Lagos Life mailbox (account Settings)
//
// A mailbox is { host, user, password }.

export const mailboxReady = (box) => Boolean(box?.user && box?.password);

const openMailbox = (box) => {
    const imap = new ImapFlow({
        host: box.host || "imap.gmail.com",
        port: 993,
        secure: true,
        auth: { user: box.user, pass: box.password },
        logger: false,
        socketTimeout: 30_000,
    });
    imap.on("error", () => {}); // surfaced by the awaited calls
    return imap;
};

// Logs in and out once. Throws a readable error if the address or app password is wrong.
export async function testMailbox(box) {
    if (!mailboxReady(box)) throw new Error("Enter the email address and its app password");
    const imap = openMailbox(box);
    try {
        await imap.connect();
    } catch (err) {
        throw new Error(`Couldn't log in to ${box.user}: ${err.responseText ?? err.message}`);
    } finally {
        await imap.logout().catch(() => {});
    }
}

// Is this email really from `sender`? Anyone can type "Kuda" in a From name, so the address must
// match AND the DKIM signature of the sender's domain must pass.
function genuine(mail, sender) {
    if (mail.from?.value?.[0]?.address?.toLowerCase() !== sender.toLowerCase()) return false;
    const auth = String(mail.headers.get("authentication-results") ?? "").toLowerCase();
    return auth.includes(`dkim=pass header.i=@${sender.split("@")[1].toLowerCase()}`);
}

// ---- Kuda payment alerts ----

// "Peace Chidi Ossai just sent you ₦2,000.00."
const SENT_LINE = /([A-Za-z][A-Za-z' .-]*?)\s+just sent you\s+₦\s?([\d,]+(?:\.\d+)?)/i;

export function parsePayment(text) {
    const flat = text.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").replace(/transaction notification/gi, " ");
    const m = SENT_LINE.exec(flat);
    if (!m) return null;
    return { name: m[1].trim(), amount: Number(m[2].replace(/,/g, "")) };
}

// One mailbox read serves every chat of every account for MAIL_CACHE_MS, and each email is
// downloaded and parsed only once (null = not a genuine payment alert).
const parsedById = new Map(); // "<mailbox>:<uid>" -> payment | null
let cache = { key: "", at: 0, payments: [] };

// Kuda alerts from the last hour: [{ id, at, name, amount }]
export async function recentPayments(box, kudaSender) {
    const key = `${box.user}|${kudaSender}`;
    if (cache.key === key && Date.now() - cache.at < MAIL_CACHE_MS) return cache.payments;
    const imap = openMailbox(box);
    await imap.connect();
    try {
        const lock = await imap.getMailboxLock("INBOX", { readOnly: true });
        try {
            const since = new Date(Date.now() - MAIL_LOOKBACK_MS);
            const uids = (await imap.search({ from: kudaSender, since }, { uid: true })) || [];
            const payments = [];
            for (const uid of uids) {
                const id = `${box.user}:${uid}`;
                if (!parsedById.has(id)) {
                    const msg = await imap.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true });
                    const mail = await simpleParser(msg.source);
                    const parsed = genuine(mail, kudaSender) ? parsePayment(mail.text || String(mail.html || "")) : null;
                    parsedById.set(id, parsed && mail.messageId ? { id: mail.messageId, at: msg.internalDate.getTime(), ...parsed } : null);
                }
                const p = parsedById.get(id);
                if (p && p.at >= since.getTime()) payments.push(p);
            }
            cache = { key, at: Date.now(), payments };
            return payments;
        } finally {
            lock.release();
        }
    } finally {
        await imap.logout().catch(() => {});
    }
}

// ---- Lagos Life two-step codes ("348382 is your Vatar code") ----

// Waits for a code email that arrived after `after` (ms) and returns the code. One connection is
// kept open and re-checked every few seconds; each email is only downloaded once.
export async function waitForCode(box, { after, timeoutMs = TWOFA_WAIT_MS, pollMs = 4_000 }) {
    if (!mailboxReady(box)) throw new Error("Lagos Life asked for a two-step code, but this account's Lagos Life mailbox isn't set (account Settings tab)");
    const imap = openMailbox(box);
    await imap.connect();
    try {
        const lock = await imap.getMailboxLock("INBOX", { readOnly: true });
        try {
            const seen = new Set();
            const deadline = Date.now() + timeoutMs;
            const since = new Date(after - 24 * 60 * 60_000); // IMAP "since" only has day precision
            while (Date.now() < deadline) {
                const uids = (await imap.search({ from: VATAR_SENDER, since }, { uid: true })) || [];
                let best = null;
                for (const uid of uids.filter((u) => !seen.has(u))) {
                    seen.add(uid);
                    const msg = await imap.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true });
                    if (msg.internalDate.getTime() < after - 5_000) continue; // an older code
                    const mail = await simpleParser(msg.source);
                    if (!genuine(mail, VATAR_SENDER)) continue;
                    const m = /\b(\d{4,8}) is your Vatar code\b/i.exec(mail.subject ?? "") ?? /your Vatar code is\s+(\d{4,8})\b/i.exec(mail.text ?? "");
                    const at = msg.internalDate.getTime();
                    if (m && (!best || at > best.at)) best = { code: m[1], at };
                }
                if (best) return best.code;
                await new Promise((r) => setTimeout(r, pollMs));
                await imap.noop();
            }
            throw new Error("no two-step code email arrived in time");
        } finally {
            lock.release();
        }
    } finally {
        await imap.logout().catch(() => {});
    }
}
