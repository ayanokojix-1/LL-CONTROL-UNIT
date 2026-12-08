import { Type } from "@google/genai";
import { PACKAGES, sizeLabel } from "../config.js";
import { handOff } from "../messaging.js";
import { customerNamedSize } from "../parse.js";
import { beginNewOrder, checkPayment, resendAccountDetails, sendAccountDetails } from "../payments.js";

// The AI's only hands. Every limit lives here in code: the model supplies words and a package
// size, never an amount of money. Each tool can be switched off in Settings → AI.

const SIZES = Object.keys(PACKAGES).join(", ");
const packageArg = { type: Type.INTEGER, description: `Package size in billions. One of: ${SIZES} (1000 = 1T, 2000 = 2T).` };

export const TOOL_INFO = {
    send_account_details: "Sends your bank details when a customer picks a size",
    check_payment: "Checks the Kuda alert and sends the coins when it matches",
    flag_human: "Hands a chat to you (shows as Needs you)",
    stop_replying: "Goes quiet for 24h with beggars and spammers",
};

const DECLARATIONS = [
    {
        name: "send_account_details",
        description:
            "Send your bank account details so the customer can pay for the size they picked. The customer always pays first; there is no starter. Call it once they have named a size themselves.",
        parameters: { type: Type.OBJECT, properties: { package: packageArg }, required: ["package"] },
    },
    {
        name: "check_payment",
        description:
            "Look for the customer's bank alert and, if it matches, send them their package. Call only after they said they paid and gave the full name on the paying account. The amount comes from the price list and the bank alert, not from you.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                package: packageArg,
                full_name: { type: Type.STRING, description: "Full name on the account they paid from, as they wrote it (at least 2 names)." },
            },
            required: ["package", "full_name"],
        },
    },
    {
        name: "flag_human",
        description: "Hand this chat to the account owner (custom deals, disputes, payment problems, anything you can't safely resolve). You stop replying afterwards, so send your last message to the customer first.",
        parameters: { type: Type.OBJECT, properties: { reason: { type: Type.STRING } }, required: ["reason"] },
    },
    {
        name: "stop_replying",
        description: "Stop replying to this person for 24 hours. Only for someone who keeps begging for free currency after you already said no once, or who is abusive or spamming. Never for someone asking questions.",
        parameters: { type: Type.OBJECT, properties: { reason: { type: Type.STRING } }, required: ["reason"] },
    },
];

// The declarations of the tools switched on in Settings.
export const enabledDeclarations = (tools) => DECLARATIONS.filter((d) => tools[d.name] !== false);
export const disabledToolNames = (tools) => DECLARATIONS.map((d) => d.name).filter((n) => tools[n] === false);

const validPackage = (n) => Number.isInteger(n) && n in PACKAGES;
const badPackage = () => ({ status: "error", message: `package must be one of ${SIZES}` });

const HANDLERS = {
    async send_account_details(acc, lead, { package: pkg }) {
        if (!validPackage(pkg)) return badPackage();
        if (lead.stage === "sending_rest" || (lead.paymentEmail && lead.stage !== "completed")) {
            return { status: "refused", reason: "their current order is already paid and being delivered. Tell them it's on the way." };
        }
        // The size must come from THEM, for this order (after their last completed one).
        if (!customerNamedSize(lead, pkg)) {
            return { status: "refused", reason: `they haven't named ${sizeLabel(pkg)} (or ₦${PACKAGES[pkg]}) for this order. "Ok" or "yes" is not a choice. Ask which size they want (send the price list if needed); if you think they meant ${sizeLabel(pkg)}, ask them to confirm it in their own words.` };
        }
        if (lead.stage !== "completed" && lead.detailsAt) {
            // Details already out, not paid yet, and they've switched size ("na 1k"): just change the order.
            if (pkg !== lead.package && customerNamedSize(lead, pkg, lead.detailsAt)) {
                const was = lead.package;
                lead.package = pkg;
                acc.leads.save(lead);
                return { status: "updated", message: `Order changed from ${was ? sizeLabel(was) : "?"} to ${sizeLabel(pkg)} (₦${PACKAGES[pkg]}). They already have the account details: don't resend them, just tell them to pay ₦${PACKAGES[pkg]} and say "sent".` };
            }
            // They can't find it ("wetin be the acct again?"): send the same details again, at most every 2 min.
            if (pkg === lead.package && Date.now() - (lead.detailsResentAt ?? lead.detailsAt) > 2 * 60_000) {
                await resendAccountDetails(acc, lead);
                return { status: "sent", message: `Account details sent again for ${sizeLabel(pkg)} (₦${PACKAGES[pkg]}). Tell them to pay and say "sent".` };
            }
            return { status: "refused", reason: "the details were sent moments ago; point them to the message above" };
        }
        if (lead.stage === "completed") await beginNewOrder(acc, lead);
        lead.package = pkg;
        await sendAccountDetails(acc, lead);
        return { status: "sent", message: `Account details sent for ${sizeLabel(pkg)} (₦${PACKAGES[pkg]}). Tell them to pay ₦${PACKAGES[pkg]} and say "sent"; their coins go out right after it's confirmed.` };
    },

    async check_payment(acc, lead, { package: pkg, full_name }) {
        if (!validPackage(pkg)) return badPackage();
        return checkPayment(acc, lead, { pkg, fullName: String(full_name ?? "") });
    },

    async flag_human(acc, lead, { reason }) {
        const note = `AI: ${String(reason).slice(0, 300)}`;
        await acc.leads.setStage(lead, "needs_attention", note);
        acc.notifyNeedsYou(lead, note);
        return { status: "flagged" };
    },

    async stop_replying(acc, lead, { reason }) {
        lead.ignoredUntil = Date.now() + 24 * 60 * 60_000; // after that they're answered normally again
        await acc.leads.setStage(lead, "ignored", `AI: ${String(reason).slice(0, 300)}`);
        return { status: "stopped" };
    },
};

// A failure in one of these is never left to the AI to explain: the customer is sent to your WhatsApp.
const MONEY_TOOLS = ["send_account_details", "check_payment"];

export async function runTool(acc, lead, name, args, tools) {
    const handler = HANDLERS[name];
    if (!handler || tools[name] === false) return { status: "error", message: `the tool ${name} is not available` };
    const clean = { ...(args ?? {}) };
    if (clean.package !== undefined) clean.package = Number(clean.package); // the model sometimes sends "200"
    try {
        const result = await handler(acc, lead, clean);
        acc.log(`${lead.username}: tool ${name}(${JSON.stringify(args)}) -> ${result.status}${result.reason ? ` (${result.reason.slice(0, 80)})` : ""}`);
        if (result.status === "refused") result.important = "NOTHING WAS SENT OR DONE. Never tell the customer it was, or that it is being sent.";
        return result;
    } catch (err) {
        if (["BLOCKED", "AUTH", "REFUSED_MESSAGE"].includes(err.code)) throw err; // handled by the chat loop / the turn
        acc.log(`${lead.username}: tool ${name} threw: ${err.message}`);
        if (MONEY_TOOLS.includes(name)) {
            await handOff(acc, lead, `${name} failed: ${err.message}`);
            return { status: "error", message: "The customer has already been told to contact the owner on WhatsApp. Write nothing more." };
        }
        return { status: "error", message: err.message };
    }
}
