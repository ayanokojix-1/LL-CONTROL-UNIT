import { PACKAGES, packageForAmount } from "./config.js";

// Reading what customers write. (From LL-AUTO's bot/understand/parse.js and agent/tools.js.)

// "I want 500b", "500 billion", "1T", "a trillion" -> size in billions (500, 1000), or null.
export function parsePackage(text) {
    const t = String(text).toLowerCase();
    let billions = null;
    const b = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s*\(?(?:b|bn|billion)\)?(?![a-z])/.exec(t);
    const tr = /(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s*\(?(?:t|tn|trillion)\)?(?![a-z])/.exec(t);
    if (tr) billions = Number(tr[1]) * 1000;
    else if (/\b(a\s+|one\s+)?trillion\b/.test(t)) billions = 1000;
    else if (b) billions = Number(b[1]);
    return billions in PACKAGES ? billions : null;
}

// Did the customer name this size themselves, in a message after `since`?
// "200b", "200bn", "the 200 one", "2k", "2000", and a bare small number the way people write prices
// ("2" = 2k = 200b). "Ok" after the price list is not a choice.
export function customerNamedSize(lead, pkg, since = lead.completedAt ?? 0) {
    return lead.history.some((m) => {
        if (m.from !== "them" || m.at <= since) return false;
        const text = m.body.toLowerCase();
        if (parsePackage(text) === pkg) return true;
        for (const [, num, k] of text.matchAll(/(?:^|[^\d.,])(\d[\d,]*(?:\.\d+)?)\s*(k|kay)?(?![\d])/g)) {
            const n = Number(num.replace(/,/g, "")) * (k ? 1000 : 1);
            if (n === pkg || packageForAmount(n) === pkg) return true;
            if (!k && n < 100 && packageForAmount(Math.round(n * 1000)) === pkg) return true;
        }
        return false;
    });
}

// Words people add around their name ("Suleiman Muhammed Nasir / Opay", "my name is ...").
const FILLER = new Set([
    "i", "sent", "send", "paid", "pay", "the", "amount", "is", "my", "name", "am", "naira", "ngn", "and", "from", "its", "it's", "name:", "kay", "k", "check", "done",
    "opay", "kuda", "palmpay", "moniepoint", "gtb", "gtbank", "zenith", "uba", "firstbank", "wema", "sterling", "fcmb", "polaris", "fidelity", "stanbic", "ecobank", "jaiz", "keystone", "accessbank", "bank", "account", "acct", "acc", "mr", "mrs", "miss",
]);

// "Ossai Peace Chidi 2000" -> ["ossai", "peace", "chidi"]
export function nameTokens(text) {
    return String(text)
        .replace(/₦?\s?\d[\d,]*(?:\.\d+)?\s*(k|kay)?/gi, " ")
        .toLowerCase()
        .split(/[^a-z']+/)
        .filter((w) => w.length > 1 && !FILLER.has(w));
}

// Every name they gave must be in the name on the bank alert, any order, any case; at least 2 names.
export function nameMatches(given, alertName) {
    if (given.length < 2) return false;
    const names = new Set(alertName.toLowerCase().split(/[^a-z']+/).filter(Boolean));
    return given.every((w) => names.has(w));
}

// Sizes always go out as 200(B) / 1(T), never 200b / 1T (Lagos Life is picky about money talk).
export const bracketSizes = (text) => text.replace(/(\d+(?:\.\d+)?)\s?([bt])(?![a-z0-9(])/gi, (_, n, u) => `${n}(${u.toUpperCase()})`);

// "2k" -> "2(K)": the fallback when Lagos Life refuses a message.
export const bracketPrices = (text) => text.replace(/(\d+(?:\.\d+)?)\s?k(?![a-z0-9(])/gi, (_, n) => `${n}(K)`);

// Lagos Life refuses a message with sell talk ("sell" / "currency" / "top up") AND prices in it, while
// either alone goes through. So such a message is split in two: the sell-talk sentences, then the rest.
const SELL_TALK = /\b(sell(s|ing)?|sold|buy(s|ing)?|currenc(y|ies)|top[\s-]?up)\b/i;
const HAS_PRICE = /\d\s*\(?k\)?(?![a-z])|=\s*\d/i;
const tidy = (lines) => lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
export function splitSellTalk(text) {
    if (!SELL_TALK.test(text) || !HAS_PRICE.test(text)) return [text];
    // Best: cut right after the last sell-talk sentence, so the order stays as written.
    const pieces = text.split(/((?<=[.!?:])[ \t]+|\n+)/); // sentences, with the gaps between them kept
    let last = -1;
    pieces.forEach((p, i) => {
        if (i % 2 === 0 && SELL_TALK.test(p)) last = i;
    });
    let first = tidy([pieces.slice(0, last + 1).join("")]);
    let second = tidy([pieces.slice(last + 1).join("")]);
    if (HAS_PRICE.test(first)) {
        // Prices come before the sell talk: pull the sell-talk sentences out into their own message.
        const talk = [];
        const rest = text.split("\n").map((line) => {
            if (!SELL_TALK.test(line)) return line;
            const sentences = line.split(/(?<=[.!?:])\s+/);
            talk.push(sentences.filter((x) => SELL_TALK.test(x)).join(" "));
            return sentences.filter((x) => !SELL_TALK.test(x)).join(" ");
        });
        first = tidy(talk);
        second = tidy(rest);
    }
    // A single sentence with both ("you can buy 100b for 1k") can't be split: sent as is.
    if (!first || !second || HAS_PRICE.test(first)) return [text];
    return [first, second];
}
