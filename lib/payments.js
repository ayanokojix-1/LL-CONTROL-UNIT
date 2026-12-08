import { BILLION, CHECK_SCHEDULE_MS, MAX_CHUNK, PACKAGES, STEP_DELAY_MS, packageForAmount, priceOf, sizeLabel } from "./config.js";
import { query } from "./db.js";
import { formatAmount, isTemporary } from "./lagos/money.js";
import { mailboxReady, recentPayments } from "./mail.js";
import { handOff, say, sendSequence } from "./messaging.js";
import { nameMatches, nameTokens } from "./parse.js";
import { settings } from "./settings.js";
import { delay } from "./util.js";

// Everything about an order's money (ported from LL-AUTO's payments/check.js and money/payout.js).
// The NEW policy: the customer always pays first. There is no 10B starter any more.
//
//   1. They pick a size            -> sendAccountDetails (the account number, sent by code)
//   2. They pay and give their name -> checkPayment reads the Kuda alert
//   3. The alert matches            -> sendRest sends the whole package, in 100B transfers

// The bank account details, written in global Settings (the AI never types them).
const paymentLines = () => [settings.bank.accountDetails.trim()].filter(Boolean);

export async function sendAccountDetails(acc, lead) {
    const lines = paymentLines();
    if (!lines.length) throw new Error("no bank account details saved in Settings");
    lead.sent.details = 0;
    await sendSequence(acc, lead, "details", lines);
    lead.detailsAt = Date.now();
    await acc.leads.save(lead);
}

// They couldn't find the details ("wetin be the acct again?"): the same details again.
export async function resendAccountDetails(acc, lead) {
    for (const [i, line] of paymentLines().entries()) {
        if (i) await delay(STEP_DELAY_MS);
        await say(acc, lead, line);
    }
    lead.detailsResentAt = Date.now();
    acc.leads.save(lead);
}

// A completed customer starts a new order: archive the old one, clear everything per-order.
export function beginNewOrder(acc, lead) {
    lead.orders ??= [];
    lead.orders.push({ package: lead.package, completedAt: lead.completedAt, amount: lead.paymentEmail?.amount ?? null });
    for (const key of ["package", "credit", "restSent", "payer", "paymentEmail", "claimAt", "checks", "nextCheckAt", "recheckAt", "detailsAt", "detailsResentAt"]) delete lead[key];
    lead.aiCalls = 0;
    return acc.leads.setStage(lead, "chatting");
}

// The whole package, in transfers of at most 100B, progress saved after each one.
// `credit`: coins they already hold for this order (only old LL-AUTO customers who got a 10B starter).
// Transfers are limited to one every 31s per account, so instead of waiting here (and freezing every
// other chat), it stops while the cooldown runs; the next chat cycle sends the next part.
export async function sendRest(acc, lead) {
    if (!Number.isInteger(lead.package) || !(lead.package in PACKAGES)) {
        return handOff(acc, lead, "payout stopped: the order has no valid package size, nothing was sent");
    }
    const total = lead.package * BILLION - (lead.credit ?? 0);
    lead.restSent ??= 0;
    while (lead.restSent < total) {
        if (acc.money.cooldownRemaining() > 0) return; // next part on a later cycle
        const chunk = Math.min(MAX_CHUNK, total - lead.restSent);
        try {
            await acc.money.send({ to: lead.peer, amount: chunk, retries: 2 });
        } catch (err) {
            if (isTemporary(err)) {
                acc.log(`sending ${lead.username}'s coins delayed: ${err.message}`);
                return; // stage stays sending_rest: it continues next cycle
            }
            const maybe = err.ambiguous ? " (may have gone through)" : "";
            await handOff(acc, lead, `transfer failed: ${err.message}${maybe}; sent ${formatAmount(lead.restSent)} of ${formatAmount(total)} so far`);
            return;
        }
        lead.restSent += chunk;
        lead.history.push({ at: Date.now(), from: "me", body: `[sent ${formatAmount(chunk)}]` });
        await acc.leads.save(lead); // saved before the next transfer, so a restart never pays twice
    }
    lead.completedAt = Date.now();
    await acc.leads.setStage(lead, "completed");
    acc.log(`🎉 ${lead.username}: ${sizeLabel(lead.package)} delivered`);
}

// ---- payment check ----

// When the next automatic check is due, following CHECK_SCHEDULE_MS after their first claim.
function nextCheckDelay(lead) {
    const s = CHECK_SCHEDULE_MS;
    const at = lead.claimAt + s[Math.min(lead.checks, s.length - 1)];
    return Math.max(at - Date.now(), 30_000);
}

// Claims a Kuda alert for this order. Fails (returns false) if any order on any account already used it.
async function claimAlert(acc, lead, email) {
    // ON CONFLICT DO NOTHING: if the id is already there, nothing is inserted and no row comes back.
    const { rowCount } = await query(
        "INSERT INTO payments (id, account, peer, data) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING",
        [email.id, acc.id, lead.peer, JSON.stringify({ username: lead.username, amount: email.amount, name: email.name, at: Date.now() })],
    );
    return rowCount === 1;
}

async function deliver(acc, lead, email, pkg) {
    lead.package = pkg;
    lead.paymentEmail = { id: email.id, at: email.at, name: email.name, amount: email.amount };
    lead.recheckAt = null;
    acc.log(`✅ ${lead.username} paid: ${email.name} sent ₦${email.amount}`);
    await acc.leads.setStage(lead, "sending_rest");
    await sendRest(acc, lead);
    if (lead.stage === "completed") return { status: "delivered", message: `Payment confirmed (₦${email.amount}). ${sizeLabel(pkg)} has been sent. Tell them.` };
    if (lead.stage === "sending_rest") return { status: "delivery_in_progress", message: "Payment confirmed; the coins are going out in parts and will finish shortly. Tell them it's coming." };
    return { status: "error", message: "Payment confirmed but the transfer failed. The customer has already been told to contact the owner on WhatsApp. Write nothing more." };
}

// The one place a payment is verified. The AI passes a package size and a name; the amount that
// matters comes from the price list and the Kuda email. Checks are rate-limited here, not by the AI.
export async function checkPayment(acc, lead, { pkg, fullName }) {
    const box = settings.bank.mail;
    if (!mailboxReady(box)) {
        await handOff(acc, lead, "the bank mailbox isn't set up (Settings → Bank)");
        return { status: "error", message: "cannot check payments right now. The customer has already been told to contact the owner on WhatsApp. Write nothing more." };
    }
    if (!lead.detailsAt || lead.stage === "completed") return { status: "refused", reason: "no open order: the account details were not sent for this order" };
    if (lead.paymentEmail) return { status: "refused", reason: "this order is already verified" };
    if (lead.stage === "sending_rest") return { status: "delivery_in_progress", message: "already being delivered" };

    const tokens = nameTokens(fullName);
    if (tokens.length < 2) return { status: "need_full_name", message: "give at least 2 of the names on the paying account (all 3 is best)" };
    lead.payer = { nameTokens: tokens };

    lead.claimAt ??= Date.now();
    lead.checks ??= 0;
    if (lead.nextCheckAt && Date.now() < lead.nextCheckAt) {
        return { status: "too_soon", message: "a check ran moments ago; the next one is automatic. Do not call again, just reassure them." };
    }
    if (lead.checks >= CHECK_SCHEDULE_MS.length) {
        await handOff(acc, lead, `no matching payment from ${tokens.join(" ")} after ${lead.checks} checks`);
        return { status: "gave_up", message: "no payment found after all checks. The customer has already been told to contact the owner on WhatsApp. Write nothing more." };
    }

    let payments;
    try {
        payments = await recentPayments(box, settings.bank.kudaSender);
    } catch (err) {
        acc.log(`bank mailbox read failed: ${err.message}`);
        lead.nextCheckAt = lead.recheckAt = Date.now() + 60_000; // not counted as a check
        acc.leads.save(lead);
        return { status: "mailbox_unavailable", message: "could not read the mailbox just now; a recheck is scheduled automatically." };
    }
    lead.checks++;

    // Anything paid after we gave the account details can be this order's, unless already used.
    const inWindow = payments.filter((e) => e.at >= lead.detailsAt);
    const { rows } = await query("SELECT id FROM payments WHERE id = ANY($1)", [inWindow.map((e) => e.id)]);
    const used = new Set(rows.map((r) => r.id));
    const named = inWindow.filter((e) => !used.has(e.id) && nameMatches(tokens, e.name));

    for (const exact of named.filter((e) => e.amount === priceOf(pkg))) {
        if (await claimAlert(acc, lead, exact)) return deliver(acc, lead, exact, pkg);
    }

    const other = named.find((e) => packageForAmount(e.amount));
    if (other) {
        const alt = packageForAmount(other.amount);
        acc.leads.save(lead);
        return {
            status: "amount_differs",
            expected_naira: priceOf(pkg),
            paid_naira: other.amount,
            matching_package: alt,
            message: `They paid ₦${other.amount}, not ₦${priceOf(pkg)}. ₦${other.amount} buys ${sizeLabel(alt)}. Offer that; if they agree call check_payment again with package ${alt}.`,
        };
    }
    if (named.length) acc.log(`${lead.username}: alert from ${named[0].name} for ₦${named[0].amount} matches no package`);

    lead.nextCheckAt = lead.recheckAt = Date.now() + nextCheckDelay(lead);
    acc.leads.save(lead);
    return { status: "not_found_yet", message: "no matching alert yet. A recheck is scheduled automatically; tell them you're still checking and to hold on." };
}
