import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { AI_ERRORS_BEFORE_HANDOFF, AI_MAX_CALLS_PER_LEAD, AI_RATE_LIMIT_PER_MIN, STEP_DELAY_MS } from "../config.js";
import { handOff, ownerSpokeSince, say } from "../messaging.js";
import { keyFor, settings } from "../settings.js";
import { codedError, delay, log } from "../util.js";
import { buildSystem, facts, transcript } from "./prompt.js";
import { disabledToolNames, enabledDeclarations, runTool } from "./tools.js";

// One AI turn (ported from LL-AUTO's agent/turn.js): they wrote something (or a system event fired)
// -> Gemini replies and may use tools. Code checks every reply before it goes out.

// ---- Gemini clients + limits, one set per API key ----
// Each account uses its own key (or the default one from Settings). Accounts that share a key share
// its limits; accounts with their own keys never slow each other down.

const perKey = new Map(); // key -> { gemini, recentCalls: [times], cooldownUntil }
function keyState(key) {
    if (!key) return null;
    if (!perKey.has(key)) perKey.set(key, { gemini: new GoogleGenAI({ apiKey: key }), recentCalls: [], cooldownUntil: 0 });
    return perKey.get(key);
}

// A 429 (rate limit) pauses that key's AI turns until Gemini says it's fine, instead of failing chat after chat.
function noteRateLimit(key, err) {
    const msg = String(err?.message ?? err);
    if (!/429|RESOURCE_EXHAUSTED/.test(msg)) return false;
    const secs = Number(/retryDelay"?:\s*"?(\d+)/.exec(msg)?.[1] ?? 20);
    keyState(key).cooldownUntil = Date.now() + (secs + 2) * 1000;
    log(`Gemini rate limit hit for key ••••${key.slice(-3)}, its AI paused for ${secs + 2}s`);
    return true;
}

// Rolling one-minute budget per key.
function underBudget(state) {
    const cutoff = Date.now() - 60_000;
    while (state.recentCalls.length && state.recentCalls[0] < cutoff) state.recentCalls.shift();
    return state.recentCalls.length < AI_RATE_LIMIT_PER_MIN;
}
// Should this key wait before its next call? (No key = nothing to wait for; the AI is off anyway.)
export const aiBusy = (key) => {
    const state = keyState(key);
    return Boolean(state) && (Date.now() < state.cooldownUntil || !underBudget(state));
};

// "How much it thinks before answering". Gemini 2.5 models take a token budget, newer ones a level.
function thinkingConfig(model, level) {
    const is25 = /gemini-2\.5/.test(model);
    if (level === "off") return is25 && !/pro/.test(model) ? { thinkingBudget: 0 } : undefined;
    if (is25) return { thinkingBudget: { low: 1024, medium: 4096, high: 8192 }[level] ?? 1024 };
    return { thinkingLevel: ThinkingLevel[level.toUpperCase()] ?? ThinkingLevel.LOW };
}

function modelCall(state, contents) {
    const { model, thinking, tools } = settings.ai;
    const declarations = enabledDeclarations(tools);
    return state.gemini.models.generateContent({
        model,
        contents,
        config: {
            systemInstruction: buildSystem(settings.ai, disabledToolNames(tools)),
            temperature: 0.5,
            ...(declarations.length && { tools: [{ functionDeclarations: declarations }] }),
            ...(thinkingConfig(model, thinking) && { thinkingConfig: thinkingConfig(model, thinking) }),
        },
    });
}

// ---- Checks on what the model wrote ----

const SEND_TOOLS = ["send_account_details"];
// Claims that something is going out right now / went out ("I'm sending the details", "I've sent it").
const CLAIMS_SENDING = /\b(dey send|i'?m sending|sending (it|am|you|the|your)|i'?ve sent|i sent|i dey drop|dropping (it|am|the))\b|\b(i'?ll|i will|i go|let me) (send|drop)\b[^.?!]{0,30}\bnow\b/i;
const MAX_ROUNDS = 5; // model calls per turn (tool results go back to the model)

// The model sometimes writes "Call flag_human(reason=...)" as prose instead of calling the tool. That
// must never reach the customer: that part is dropped, and the two harmless tools are run for real.
const TOOL_AS_TEXT = /\b(flag_human|stop_replying|check_payment|send_account_details)\s*\((.*)\)/is;
async function stripToolText(acc, lead, text) {
    const kept = [];
    for (const part of text.split("|||")) {
        const m = TOOL_AS_TEXT.exec(part);
        if (!m) {
            kept.push(part);
            continue;
        }
        const [, name, args] = m;
        acc.log(`${lead.username}: model wrote ${name}(...) as text, not sent`);
        if (name === "flag_human" || name === "stop_replying") {
            await runTool(acc, lead, name, { reason: args.replace(/^\s*reason\s*=\s*/i, "").replace(/^"|"$/g, "") }, settings.ai.tools);
        }
    }
    return kept.join("|||").trim();
}

// Account details only ever go out through send_account_details (code). Any part of a reply with
// an account-number-like run of 10 digits is never sent.
const ACCOUNT_NUMBER = /(?<![\d])\d(?:[\s-]?\d){9}(?![\d])/;
const BANK_WORDS = /\b(opay|kuda|palmpay|moniepoint|gtb|gtbank|access bank|zenith|uba|first bank|wema|sterling|fidelity|acct|account (number|no|details))\b/i;
function dropAccountNumbers(acc, lead, text) {
    const parts = text.split("|||");
    const kept = parts.filter((p) => !ACCOUNT_NUMBER.test(p) && !(BANK_WORDS.test(p) && /\d{6,}/.test(p.replace(/[\s-]/g, ""))));
    if (kept.length < parts.length) acc.log(`${lead.username}: BLOCKED a reply with an account number in it`);
    return kept.join("|||").trim();
}
const NO_ACCOUNT_NUMBERS =
    'SYSTEM: your last reply was NOT sent because it contained an account number. Never type any account number or bank details yourself. Account details are sent only by the send_account_details tool, and if they were already sent for this order, just tell them to pay and say "sent". Write your reply again.';

// The model sometimes writes a note to itself into the message. The customer is always "you", so a
// sentence talking ABOUT them is a note: that sentence is dropped, the rest still goes.
const NOTE_TO_SELF = /\b(the customer|the user|ask (if|whether) (they|he|she)|if they agree|they agree to|stand firm|tell (them|him|her) (that|to|about|the|you)|we need to (ask|tell|explain|stand|confirm with))\b/i;
function dropNotes(acc, lead, text) {
    return text
        .split("|||")
        .map((part) => {
            const sentences = part.split(/(?<=[.!?])\s+/);
            const kept = sentences.filter((s) => !NOTE_TO_SELF.test(s));
            if (kept.length < sentences.length) acc.log(`${lead.username}: dropped a note-to-self from the reply`);
            return kept.join(" ");
        })
        .filter((p) => p.trim())
        .join("|||");
}

const ACK_ONLY = /^(ok+|okay|alright|thanks?|thank you|tnx|thx|👍🏾?|🙏🏾?|yes|yh)\W*$/i;

async function sendReply(acc, lead, text, guard) {
    const parts = text.split("|||").map((s) => s.trim()).filter(Boolean).slice(0, 3);
    for (const [i, part] of parts.entries()) {
        if (i) await delay(STEP_DELAY_MS);
        await say(acc, lead, part, guard);
    }
}

// Checked right before every message and every tool the AI uses:
// - you pressed Pause AI while it was thinking or "typing…": stop at once (AI_PAUSED), send nothing more;
// - you typed to them yourself meanwhile (in the game, or in this app): its reply was written without
//   seeing that, so it doesn't go out (returns true -> OWNER_REPLIED).
const youSpoke = (acc, lead, since) => async () => {
    if (lead.aiPaused) throw codedError("you paused the AI", "AI_PAUSED");
    return lead.history.some((h) => h.intent === "manual" && h.at > since) || (await ownerSpokeSince(acc, lead, since - 30_000));
};

function setup(lead, event) {
    const note = event ? `\n\nSystem note (trusted): ${event}` : "";
    return `${facts(lead)}\n\nConversation so far:\n${transcript(lead)}\n\nWrite your next reply (or nothing).${note}`;
}

// ---- The turn ----

// `fresh`: their new messages. `event`: a system note for the model. `commit` is called once the first
// model answer arrives, so a failed first call leaves their messages unread and the next cycle retries.
export async function agentTurn(acc, lead, { fresh = [], event = null, commit }) {
    const key = keyFor(acc.doc);
    const state = keyState(key);
    if (!state) return;
    lead.aiCalls ??= 0;
    if (lead.aiCalls >= AI_MAX_CALLS_PER_LEAD) return handOff(acc, lead, `AI limit reached (${AI_MAX_CALLS_PER_LEAD} model calls this order)`);

    // Their messages go into the history now, so the model sees them in the transcript.
    const entries = fresh.map((m) => ({ at: m.at, from: "them", body: String(m.body ?? ""), ...(m.social ? { social: true } : {}) }));
    const draft = { ...lead, history: [...lead.history, ...entries] };

    let contents = [{ role: "user", parts: [{ text: setup(draft, event) }] }];
    let committed = false;
    const commitOnce = () => {
        if (committed) return;
        committed = true;
        lead.history.push(...entries);
        lead.history.sort((a, b) => a.at - b.at); // your own messages may sit between theirs
        lead.updatedAt = Date.now();
        commit?.();
        acc.leads.save(lead);
    };

    let refusedSend = false;
    const guard = youSpoke(acc, lead, Date.now());
    try {
        for (let round = 0; round < MAX_ROUNDS; round++) {
            state.recentCalls.push(Date.now());
            const response = await modelCall(state, contents);
            lead.aiCalls++;
            commitOnce();

            const content = response.candidates?.[0]?.content;
            const parts = content?.parts ?? [];
            const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
            const calls = parts.filter((p) => p.functionCall).map((p) => p.functionCall);

            let reply = text ? dropNotes(acc, lead, await stripToolText(acc, lead, text)) : "";
            const cleaned = dropAccountNumbers(acc, lead, reply);
            if (cleaned !== reply) {
                reply = cleaned;
                // Nothing left and no tools to run: tell it why and let it write again.
                if (!reply && !calls.length) {
                    contents = [...contents, content, { role: "user", parts: [{ text: NO_ACCOUNT_NUMBERS }] }];
                    continue;
                }
            }
            // A refused send earlier in this turn: never let "I'm sending it now" through.
            if (reply && refusedSend && CLAIMS_SENDING.test(reply)) {
                acc.log(`${lead.username}: dropped a reply claiming a send that was refused`);
                reply = "";
            }
            // Text that comes with send_account_details only goes out if the send actually worked.
            const sendCalls = calls.filter((c) => SEND_TOOLS.includes(c.name));
            if (reply && !sendCalls.length) await sendReply(acc, lead, reply, guard);
            lead.aiErrors = 0;
            if (!calls.length) {
                const last = fresh.at(-1)?.body ?? "";
                if (!reply && fresh.length && !ACK_ONLY.test(String(last).trim())) acc.log(`${lead.username}: AI chose not to reply to ${JSON.stringify(String(last).slice(0, 80))}`);
                return;
            }

            if (await guard()) throw codedError("you replied yourself", "OWNER_REPLIED"); // no account details over your head
            const results = [];
            for (const call of calls) {
                results.push({ functionResponse: { name: call.name, response: await runTool(acc, lead, call.name, call.args, settings.ai.tools) } });
            }
            const sendFailed = results.some((r) => SEND_TOOLS.includes(r.functionResponse.name) && !["sent", "updated"].includes(r.functionResponse.response.status));
            if (sendFailed) refusedSend = true;
            if (reply && sendCalls.length && !sendFailed) await sendReply(acc, lead, reply, guard);
            contents = [...contents, content, { role: "user", parts: results }];
            // Handed to you, or ignored: stop here.
            if (["needs_attention", "ignored"].includes(lead.stage)) return;
        }
        acc.log(`${lead.username}: AI tool loop hit ${MAX_ROUNDS} rounds`);
    } catch (err) {
        // A block or a dead session isn't the AI failing: the chat loop deals with those.
        if (err.code === "BLOCKED" || err.code === "AUTH") throw err;
        // You pressed Pause AI mid-turn: whatever wasn't sent yet is dropped. (Resume AI picks it up again.)
        if (err.code === "AI_PAUSED") {
            commitOnce();
            lead.pendingEvent = null;
            acc.log(`${lead.username}: AI paused mid-reply, nothing more was sent`);
            return acc.leads.save(lead);
        }
        // You answered them while the AI was writing: drop its reply.
        if (err.code === "OWNER_REPLIED") {
            commitOnce();
            lead.pendingEvent = null;
            acc.log(`${lead.username}: you replied yourself, so the AI's reply was dropped`);
            return acc.leads.save(lead);
        }
        // Lagos Life refused the reply's text twice. Trying again risks a mute, so it's yours now.
        if (err.code === "REFUSED_MESSAGE") {
            commitOnce();
            lead.pendingEvent = null;
            const note = `Lagos Life refused the AI's reply twice (422), nothing was sent. It tried to say: "${String(err.text).slice(0, 250)}"`;
            acc.notifyNeedsYou(lead, note);
            return acc.leads.setStage(lead, "needs_attention", note);
        }
        if (!noteRateLimit(key, err)) {
            acc.log(`AI turn for ${lead.username} failed: ${String(err.message).slice(0, 300)}`);
            lead.aiErrors = (lead.aiErrors ?? 0) + 1;
            if (lead.aiErrors >= AI_ERRORS_BEFORE_HANDOFF) {
                lead.aiErrors = 0;
                lead.pendingEvent = null;
                return handOff(acc, lead, `the AI failed ${AI_ERRORS_BEFORE_HANDOFF} times in a row: ${String(err.message).slice(0, 150)}`);
            }
        }
        if (!committed && event) lead.pendingEvent = event; // nothing was handled: keep the event for the next try
        if (committed) {
            // Something may already have happened (a reply, a transfer): look again soon with the facts as they are now.
            lead.pendingEvent = "Your last turn was cut off by an error after some actions. Read the facts and the conversation, and finish whatever the customer is waiting for.";
        }
        acc.leads.save(lead);
    }
}

// Checks that a key works (used by the Settings page). Throws a readable error if not.
export async function testGeminiKey(apiKey, model) {
    const g = new GoogleGenAI({ apiKey });
    const res = await g.models.generateContent({ model, contents: [{ role: "user", parts: [{ text: "Reply with the word OK." }] }] });
    return (res.text ?? "").trim().slice(0, 40);
}
