import { Account } from "./account.js";
import { loadAll } from "./db.js";
import { broadcast } from "./events.js";
import { loginToLagos } from "./lagos/client.js";
import { DEFAULT_JOBS } from "./config.js";

// Every Lagos Life account added to LLCU, by Lagos Life user id.

const accounts = new Map();

export const registry = {
    has: (id) => accounts.has(id),
    get: (id) => accounts.get(id),
    all: () => [...accounts.values()].sort((a, b) => (a.doc.position ?? 0) - (b.doc.position ?? 0)),
};

// Starts every saved account (at server start).
export async function loadAccounts() {
    for (const doc of await loadAll("accounts")) {
        const acc = new Account(doc, registry);
        accounts.set(acc.id, acc);
        await acc.start();
        acc.log("Started");
    }
}

// Sidebar "Add account" and "Log in again". The password is only used to log in, never saved.
export async function loginAccount(username, password) {
    const { auth, user } = await loginToLagos(username, password);
    const existing = accounts.get(user.id);
    if (existing) {
        existing.doc.username = user.username;
        existing.doc.name = user.name ?? existing.doc.name;
        existing.relogin(auth);
        return existing;
    }
    const doc = {
        _id: user.id,
        username: user.username,
        name: user.name ?? null,
        auth,
        pin: "",
        llMail: { host: "imap.gmail.com", user: "", password: "" },
        aiEnabled: true,
        jobs: structuredClone(DEFAULT_JOBS),
        jobState: { ids: [], lastActivity: Date.now() },
        loggedOut: false,
        addedAt: Date.now(),
        position: accounts.size,
    };
    const acc = new Account(doc, registry);
    await acc.save();
    accounts.set(acc.id, acc);
    await acc.start();
    acc.log("Account added");
    broadcast("account", { account: acc.id });
    return acc;
}

// Removes the account from LLCU (its chats on Lagos Life are untouched).
export async function removeAccount(id) {
    const acc = accounts.get(id);
    if (!acc) return;
    accounts.delete(id);
    await acc.remove();
    broadcast("account", { account: id, removed: true });
}
