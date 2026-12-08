// Quick self-test of the pure logic (no Lagos Life, no MongoDB, no Gemini): `npm run check`.
// Run it after changing prices, the parsers or the prompt.
import assert from "node:assert/strict";
import { PACKAGES, packageForAmount, sizeLabel } from "../lib/config.js";
import { buildSystem, DEFAULT_SYSTEM, transcript } from "../lib/ai/prompt.js";
import { disabledToolNames, enabledDeclarations } from "../lib/ai/tools.js";
import { formatAmount, parseAmount } from "../lib/lagos/money.js";
import { parsePayment } from "../lib/mail.js";
import { bracketPrices, bracketSizes, customerNamedSize, nameMatches, nameTokens, parsePackage, splitSellTalk } from "../lib/parse.js";

let passed = 0;
const test = (name, fn) => {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
};

test("price list", () => {
    assert.deepEqual(PACKAGES, { 10: 100, 30: 300, 50: 500, 100: 1000, 200: 2000, 500: 5000, 700: 7000, 1000: 8000, 2000: 16000 });
    assert.equal(packageForAmount(8000), 1000);
    assert.equal(packageForAmount(16000), 2000);
    assert.equal(packageForAmount(300), 30);
    assert.equal(packageForAmount(1500), null);
    assert.equal(sizeLabel(2000), "2T");
});

test("parsePackage", () => {
    assert.equal(parsePackage("I want 500b"), 500);
    assert.equal(parsePackage("2T please"), 2000);
    assert.equal(parsePackage("a trillion"), 1000);
    assert.equal(parsePackage("10 billion"), 10);
    assert.equal(parsePackage("150b"), null); // not on the list any more
});

test("customerNamedSize", () => {
    const lead = (body) => ({ history: [{ from: "them", at: 10, body }] });
    assert.ok(customerNamedSize(lead("the 1k one"), 100));
    assert.ok(customerNamedSize(lead("16k"), 2000));
    assert.ok(customerNamedSize(lead("I go take 7"), 700)); // 7 = 7k
    assert.ok(customerNamedSize(lead("100 naira own"), 10)); // ₦100 = 10b
    assert.ok(!customerNamedSize(lead("ok"), 100));
    assert.ok(!customerNamedSize({ history: [{ from: "me", at: 10, body: "1k" }] }, 100)); // only their words count
    assert.ok(!customerNamedSize({ history: [{ from: "them", at: 5, body: "1k" }], completedAt: 9 }, 100)); // last order's choice
});

test("payer names", () => {
    assert.deepEqual(nameTokens("Ossai Peace Chidi 2000 opay"), ["ossai", "peace", "chidi"]);
    assert.ok(nameMatches(["peace", "ossai"], "Peace Chidi Ossai"));
    assert.ok(!nameMatches(["peace"], "Peace Chidi Ossai"));
    assert.ok(!nameMatches(["peace", "john"], "Peace Chidi Ossai"));
});

test("Kuda alert parsing", () => {
    assert.deepEqual(parsePayment("Transaction Notification Peace Chidi Ossai just sent you ₦2,000.00."), { name: "Peace Chidi Ossai", amount: 2000 });
    assert.equal(parsePayment("hello"), null);
});

test("amounts", () => {
    assert.equal(parseAmount("50b"), 50e9);
    assert.equal(parseAmount("1.5T"), 1.5e12);
    assert.equal(parseAmount("10,000"), 10000);
    assert.equal(parseAmount("abc"), null);
    assert.equal(parseAmount("-5b"), null);
    assert.equal(formatAmount(50e9), "₦50B");
    assert.equal(formatAmount(2e12), "₦2T");
});

test("message rewriting", () => {
    assert.equal(bracketSizes("100b and 1T"), "100(B) and 1(T)");
    assert.equal(bracketPrices("1k and 2k"), "1(K) and 2(K)");
    assert.deepEqual(splitSellTalk("I sell coins. 100b = 1k"), ["I sell coins.", "100b = 1k"]);
    assert.deepEqual(splitSellTalk("How far"), ["How far"]);
});

test("system instruction", () => {
    const ai = { systemInstruction: null };
    const sys = buildSystem(ai, []);
    assert.ok(sys.includes("2T = ₦16000"));
    assert.ok(!sys.includes("{{PRICE_LIST}}"));
    assert.ok(!/starter/i.test(DEFAULT_SYSTEM), "the default prompt must not mention a starter");
    assert.ok(DEFAULT_SYSTEM.includes("I used to send first but got scammed several times"));
    assert.ok(buildSystem(ai, ["check_payment"]).includes("TOOLS SWITCHED OFF RIGHT NOW: check_payment"));
    assert.equal(buildSystem({ systemInstruction: "Custom {{PRICE_LIST}}" }, []).startsWith("Custom 10b = ₦100"), true);
});

test("tool switches", () => {
    const tools = { send_account_details: true, check_payment: false, flag_human: true, stop_replying: true };
    assert.deepEqual(enabledDeclarations(tools).map((d) => d.name), ["send_account_details", "flag_human", "stop_replying"]);
    assert.deepEqual(disabledToolNames(tools), ["check_payment"]);
});

test("transcript labels coin notes", () => {
    const text = transcript({ history: [{ from: "them", at: 1, body: "ade sent you ₦5,000 💸", social: true }, { from: "them", at: 2, body: "hi" }] });
    assert.match(text, /IN-GAME COINS/);
    assert.match(text, /Customer: hi/);
});

console.log(`\nAll ${passed} checks passed.`);
