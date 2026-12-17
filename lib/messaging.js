import { STEP_DELAY_MS, TYPING_SECONDS, helpMessage } from "./config.js";
import { isBlocked, isForbidden } from "./lagos/client.js";
import { bracketPrices, bracketSizes, splitSellTalk } from "./parse.js";
import { settings } from "./settings.js";
import { codedError, delay, withRetry } from "./util.js";

// Sending and reading chat messages for the AI and the job pitch (ported from LL-AUTO's
// chat/messaging.js and chat/handoff.js). Every function takes `acc`, the Account it acts for.

// Did a failed send mean "they blocked us"? A 403 only counts as a block once the player search
// confirms they're gone. If our own session is the problem, this throws an AUTH error instead.
export async function blockedOrRethrow(acc, err, peer, username) {
    if (isBlocked(err)) return true;
    if (!isForbidden(err)) return false;
    const seen = await acc.client.searchFor(peer, username);
    if (seen === "blocked") return true;
    if (seen === "session") throw codedError("Lagos Life refused the message and the player search: this account looks logged out", "AUTH");
    acc.log(`403 for ${username}, but ${seen === "visible" ? "they still show in search, so not a block" : "couldn't confirm a block"}`);
    return false;
}

// One message, the way a person sends it: "typing…" first, sizes written 200(B).
// `guard`: checked right before sending; if it returns true nothing is sent (OWNER_REPLIED).
// Returns the text that actually went out.
export async function sendText(acc, lead, message, guard) {
    const { peer, username } = lead;
    if (TYPING_SECONDS) await acc.live.typingFor(peer, TYPING_SECONDS).catch(() => false);
    let stop = false;
    try {
        stop = Boolean(guard && (await guard()));
    } catch (err) {
        acc.live.stopTyping(peer); // e.g. you pressed Pause AI during "typing…"
        throw err;
    }
    if (stop) {
        acc.live.stopTyping(peer);
        throw codedError("you replied to them yourself, so the AI's reply was dropped", "OWNER_REPLIED");
    }
    let text = bracketSizes(message);
    try {
        await acc.client.send(peer, text);
    } catch (err) {
        if (await blockedOrRethrow(acc, err, peer, username)) throw codedError(`${username} blocked this account`, "BLOCKED");
        if (err.status !== 422) throw err;
        // Lagos Life refused the text itself (422), most likely for looking like money talk; 3 refusals
        // in a row mute the account. Never resend the same text: bracket the k prices and try once.
        acc.log(`message to ${username} refused (422): ${JSON.stringify(text.slice(0, 200))}`);
        const softer = bracketPrices(text);
        if (softer === text) throw codedError("Lagos Life refused the message (422)", "REFUSED_MESSAGE", { text });
        try {
            await acc.client.send(peer, softer);
            text = softer;
        } catch (err2) {
            throw err2.status === 422 ? codedError("Lagos Life refused the message twice (422)", "REFUSED_MESSAGE", { text: softer }) : err2;
        }
    }
    acc.chat?.chatChanged(peer); // pages with this chat open show it at once
    return text;
}

// A free-form message, saved in the lead's history. Sell talk next to prices goes out as two messages.
export async function say(acc, lead, body, guard) {
    for (const [i, part] of splitSellTalk(body).entries()) {
        if (i) await delay(STEP_DELAY_MS);
        const sent = await sendText(acc, lead, part, guard);
        lead.history.push({ at: Date.now(), from: "me", body: sent });
        acc.leads.save(lead);
    }
}

// Sends messages[lead.sent[key]..] in order, saving progress after each one, so a restart
// continues where it stopped and nobody gets the same message twice.
export async function sendSequence(acc, lead, key, messages, gapMs = STEP_DELAY_MS) {
    lead.sent[key] ??= 0;
    while (lead.sent[key] < messages.length) {
        const body = await sendText(acc, lead, messages[lead.sent[key]]);
        lead.sent[key]++;
        lead.history.push({ at: Date.now(), from: "me", body });
        await acc.leads.save(lead);
        if (lead.sent[key] < messages.length) await delay(gapMs);
    }
}

// Someone the AI has never handled wrote to us. Their unanswered messages at the end of the chat
// (only the ones after `since`) are for the AI to answer; up to 30 messages before that become the
// history, so the AI sees an old client's earlier chat. -> { history, lastAt }
export async function earlierChat(acc, peer, since) {
    const messages = (await withRetry(() => acc.client.messages(peer))).sort((a, b) => a.at - b.at);
    let tail = messages.length;
    while (tail > 0 && !messages[tail - 1].mine && messages[tail - 1].at > since) tail--;
    const before = messages.slice(0, tail);
    return {
        history: before.slice(-30).map(toHistory),
        lastAt: Math.max(since, ...before.map((m) => m.at)),
    };
}

const toHistory = (m) => ({ at: m.at, from: m.mine ? "me" : "them", body: String(m.body ?? ""), ...(m.social ? { social: true } : {}) });

// Did the app send this message itself? Everything it sends is saved in the lead's history, so a
// message from our side that isn't there was typed by you (in the game, or another device).
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const sentByApp = (lead, m) => lead.history.some((h) => h.from === "me" && norm(h.body) === norm(m.body) && Math.abs(h.at - m.at) < 10 * 60_000);

// Messages you typed to them yourself go into the history, so the AI knows what you told them.
export function recordYours(acc, lead, yours) {
    for (const m of yours) lead.history.push({ ...toHistory(m), intent: m.social ? "game" : "manual" });
    lead.history.sort((a, b) => a.at - b.at);
    acc.leads.save(lead);
}

// Did you type to them yourself after `since`? Used right before an AI reply goes out, so it never
// talks over you. If the check itself fails, the reply goes out.
export async function ownerSpokeSince(acc, lead, since) {
    try {
        const messages = await acc.client.messages(lead.peer, since);
        const yours = messages.filter((m) => m.mine && !m.social && norm(m.body) && m.at > since && !sentByApp(lead, m));
        if (!yours.length) return false;
        recordYours(acc, lead, yours);
        return true;
    } catch {
        return false;
    }
}

// Their replies we haven't handled yet, plus anything you typed that the app didn't send.
// Doesn't move lead.lastAt: that happens when the batch is actually answered.
export async function peekReplies(acc, lead, ownSince = lead.lastAt) {
    const messages = await withRetry(() => acc.client.messages(lead.peer, lead.lastAt));
    if (acc.client.isBlocked(lead.peer)) throw codedError(`${lead.username} blocked this account`, "BLOCKED");
    const fresh = messages.filter((m) => !m.mine && m.at > lead.lastAt).sort((a, b) => a.at - b.at);
    // Game notes from our side ("You sent them ₦10B 💸") count too: that's how the AI learns you sent coins by hand.
    const yours = messages.filter((m) => m.mine && norm(m.body) && m.at > Math.max(lead.lastAt, ownSince) && !sentByApp(lead, m));
    return { fresh, yours, head: Math.max(lead.lastAt, ...messages.map((m) => m.at)) };
}

// They blocked us: never messaged again. If money was in play it goes to "Needs you" so you can check.
export function markBlocked(acc, lead) {
    if (lead.blockedAt && ["blocked", "needs_attention"].includes(lead.stage)) return;
    lead.blockedAt = Date.now();
    lead.replyDue = null;
    acc.log(`blocked by ${lead.username}`);
    if (lead.paymentEmail || lead.stage === "sending_rest") return acc.leads.setStage(lead, "needs_attention", "blocked this account mid-order after paying: check the payment and the coins yourself");
    return acc.leads.setStage(lead, "blocked");
}

// Something broke that the app can't fix (a money action failed, or the AI keeps failing for this
// person). Code, not the AI, tells them to reach you on WhatsApp, and the chat goes to "Needs you".
// Sent at most once a day per person, and never while you've paused the AI for them.
const HELP_EVERY_MS = 24 * 60 * 60_000;
export async function handOff(acc, lead, reason) {
    await acc.leads.setStage(lead, "needs_attention", reason);
    acc.log(`⚠ ${lead.username} needs you: ${reason}`);
    acc.notifyNeedsYou(lead, reason);
    if (lead.aiPaused || Date.now() - (lead.helpSentAt ?? 0) < HELP_EVERY_MS) return;
    try {
        await say(acc, lead, helpMessage(settings.ownerWhatsapp));
        lead.helpSentAt = Date.now();
        acc.leads.save(lead);
    } catch (err) {
        if (err.code === "BLOCKED") return markBlocked(acc, lead);
        acc.log(`couldn't send ${lead.username} the WhatsApp message: ${err.message}`);
    }
}
