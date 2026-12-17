// LLCU web app. Plain JavaScript, no build step.
//
// Sections:
//   1. helpers (DOM builder, API calls, formatting, toasts, menus, dialogs)
//   2. state + preferences
//   3. website login + start-up
//   4. sidebar (accounts) + layout (single / split view)
//   5. Pane: one account (Chats / Jobs / Settings / Activity tabs)
//   6. dialogs: add account, send coins, resume AI, global settings
//   7. live updates (Server-Sent Events) + notifications
//
// Everything that comes from Lagos Life (names, messages) is put on the page with textContent,
// never as HTML, so nobody can inject code into this page by sending you a message.

// =====================================================================================
// 1. helpers
// =====================================================================================

const $ = (sel, root = document) => root.querySelector(sel);

// h("div", { class: "x", text: "hi", onclick: fn }, child1, child2) -> <div class="x">hi…</div>
function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props ?? {})) {
        if (value === null || value === undefined || value === false) continue;
        if (key === "class") el.className = value;
        else if (key === "text") el.textContent = value;
        else if (key === "value") el.value = value;
        else if (key === "checked") el.checked = Boolean(value);
        else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
        else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat()) {
        if (child === null || child === undefined || child === false) continue;
        el.append(child instanceof Node ? child : String(child));
    }
    return el;
}

// ---- icons ----
// Simple line icons (24×24, drawn with the text colour). icon("send") -> <svg>.
const ICONS = {
    menu: "M4 6h16M4 12h16M4 18h16",
    x: "M18 6 6 18M6 6l12 12",
    more: "M12 5h.01M12 12h.01M12 19h.01",
    back: "M19 12H5M12 19l-7-7 7-7",
    plus: "M12 5v14M5 12h14",
    send: "M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z",
    search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35",
    play: "M7 4.5v15l12-7.5z",
    pause: "M8 5v14M16 5v14",
    stop: "M7 7h10v10H7z",
    edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
    select: "M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
    block: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zM4.9 4.9l14.2 14.2",
    wallet: "M20 12V8H6a2 2 0 0 1 0-4h12v4M4 6v12a2 2 0 0 0 2 2h14v-4M18 12a2 2 0 0 0 0 4h4v-4z",
    chat: "M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.2A8.4 8.4 0 0 1 12.5 3 8.5 8.5 0 0 1 21 11.5z",
    jobs: "M4 7h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16",
    user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    users: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8",
    activity: "M22 12h-4l-3 9L9 3l-3 9H2",
    sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
    logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
    login: "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3",
    cols: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM12 3v18",
    rows: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM3 12h18",
    square: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
    down: "M12 5v14M19 12l-7 7-7-7",
    check: "M20 6 9 17l-5-5",
    checks: "M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16",
    alert: "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
    info: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01",
    bot: "M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM2 14h2M20 14h2M15 13v2M9 13v2",
    bank: "M3 21h18M5 18v-7M10 18v-7M14 18v-7M19 18v-7M12 3l9 5H3z",
    lock: "M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM8 11V7a4 4 0 0 1 8 0v4",
    mail: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6",
    bell: "M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
    reply: "M9 17l-5-5 5-5M20 18v-2a4 4 0 0 0-4-4H4",
    clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 7v5l3 2",
    bellOff: "M13.7 21a2 2 0 0 1-3.4 0M18.6 13A17.9 17.9 0 0 1 18 8M6.3 6.3A5.9 5.9 0 0 0 6 8c0 7-3 9-3 9h14M18 8a6 6 0 0 0-9.3-5M2 2l20 20",
    help: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01",
    refresh: "M21 2v6h-6M3 22v-6h6M3.5 9A9 9 0 0 1 18.4 5.6L21 8M3 16l2.6 2.4A9 9 0 0 0 20.5 15",
    trash: "M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
    list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
};
function icon(name, size = 18) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": name === "more" ? 3 : 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "icon" })) {
        svg.setAttribute(k, v);
    }
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", ICONS[name] ?? "");
    svg.append(path);
    return svg;
}

// A round avatar with the name's first letter. Each name always gets the same colour.
const HUES = [265, 215, 190, 160, 135, 40, 20, 345, 300, 235, 5, 55];
function avatar(name, extraClass = "") {
    let hash = 0;
    for (const ch of String(name ?? "")) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    return h("div", { class: `av ${extraClass}`, style: `--h:${HUES[hash % HUES.length]}`, text: initial(name) });
}

// Phones: swiping a message bubble to the right quotes it (like WhatsApp). Up/down still scrolls.
function swipeToReply(el, onReply) {
    let x0 = null;
    let y0 = 0;
    let dx = 0;
    let sideways = null; // decided after the finger moves a little: sideways swipe or normal scroll
    el.addEventListener("touchstart", (e) => {
        x0 = e.touches[0].clientX;
        y0 = e.touches[0].clientY;
        dx = 0;
        sideways = null;
    }, { passive: true });
    el.addEventListener("touchmove", (e) => {
        if (x0 === null) return;
        const mx = e.touches[0].clientX - x0;
        const my = e.touches[0].clientY - y0;
        if (sideways === null && Math.abs(mx) + Math.abs(my) > 8) sideways = Math.abs(mx) > Math.abs(my) * 1.5;
        if (!sideways) return;
        dx = Math.max(0, Math.min(mx, 80));
        el.style.transition = "none";
        el.style.transform = `translateX(${dx}px)`;
    }, { passive: true });
    const end = () => {
        if (sideways && dx > 50) onReply();
        el.style.transition = "";
        el.style.transform = "";
        x0 = null;
    };
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
}

// Phones: pressing and holding a message for half a second opens its menu (Quote, Edit, Delete, Select).
// Moving the finger (scrolling or swiping to quote) cancels it.
function pressAndHold(el, onHold) {
    let timer = null;
    let held = false; // the menu just opened: swallow the tap some phones send when you let go
    let x0 = 0;
    let y0 = 0;
    const cancel = () => (clearTimeout(timer), (timer = null));
    el.addEventListener("touchstart", (e) => {
        held = false;
        if (e.touches.length !== 1) return cancel();
        x0 = e.touches[0].clientX;
        y0 = e.touches[0].clientY;
        cancel();
        timer = setTimeout(() => {
            timer = null;
            held = true;
            navigator.vibrate?.(15); // a small buzz, like WhatsApp
            onHold();
        }, 500);
    }, { passive: true });
    el.addEventListener("touchmove", (e) => {
        if (timer && Math.abs(e.touches[0].clientX - x0) + Math.abs(e.touches[0].clientY - y0) > 10) cancel();
    }, { passive: true });
    el.addEventListener("touchend", cancel);
    el.addEventListener("touchcancel", cancel);
    // Stops the phone's own long-press popup (text selection / "copy") from opening on top of ours.
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    el.addEventListener("click", (e) => {
        if (!held) return;
        held = false;
        e.preventDefault();
        e.stopPropagation();
    }, true);
}

// True on a PC (a mouse that can hover); false on phones and tablets.
const hasMouse = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;

// Calls our own server. Throws an Error with a readable message on failure.
// Loads (GET) give up after 30s, so a stuck connection (e.g. a phone switching networks) can't leave
// the page waiting forever. Actions (POST) have no limit: a big coin transfer can take minutes.
async function api(path, { method = "GET", body } = {}) {
    let res;
    try {
        res = await fetch(`/api${path}`, {
            method,
            headers: method === "GET" ? {} : { "content-type": "application/json", "x-llcu": "1" },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: method === "GET" && AbortSignal.timeout ? AbortSignal.timeout(30_000) : undefined,
        });
    } catch (err) {
        if (err.name === "TimeoutError") throw new Error("LLCU took too long to answer (30s). Check your connection.");
        throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== "/login") {
        showLogin();
        throw new Error("Please log in again");
    }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
}

const initial = (name) => String(name || "?").trim().charAt(0).toUpperCase() || "?";
const pad = (n) => String(n).padStart(2, "0");
const clock = (at) => {
    const d = new Date(at);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
// Calendar yesterday (not "24h ago", which is off by an hour around clock changes).
const isYesterday = (at) => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return sameDay(at, d);
};
const dayLabel = (at) => {
    if (sameDay(at, Date.now())) return "Today";
    if (isYesterday(at)) return "Yesterday";
    return new Date(at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
};
const shortTime = (at) => {
    if (!at) return "";
    if (sameDay(at, Date.now())) return clock(at);
    if (isYesterday(at)) return "Yesterday";
    return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

// 10_000_000 -> "₦10M", 50_000_000_000 -> "₦50B"
function naira(amount) {
    for (const [suffix, size] of [["T", 1e12], ["B", 1e9], ["M", 1e6], ["K", 1e3]]) {
        if (amount >= size) return `₦${+(amount / size).toFixed(2)}${suffix}`;
    }
    return `₦${amount}`;
}
// An account's coin balance, short ("₦2.69T", rounded DOWN so it never shows more than there is),
// and in full for the tooltip ("₦2,694,007,577,202 · updated 14:05").
function balanceShort(amount) {
    for (const [suffix, size] of [["T", 1e12], ["B", 1e9], ["M", 1e6], ["K", 1e3]]) {
        if (amount >= size) return `₦${Math.floor((amount / size) * 100) / 100}${suffix}`;
    }
    return `₦${amount}`;
}
const balanceFull = (acc) =>
    `Balance: ₦${acc.balance.toLocaleString("en-NG")} · updated ${new Date(acc.balanceAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
const sizeLabel = (b) => (b >= 1000 ? `${b / 1000}T` : `${b}b`);

// "50b" -> 50_000_000_000 (same rules as the server's parseAmount), or null.
function parseAmount(text) {
    const m = /^(\d[\d,]*(?:\.\d+)?|\.\d+)\s*([kmbt])?$/i.exec(String(text ?? "").trim());
    if (!m) return null;
    const units = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };
    const amount = Math.round(Number(m[1].replace(/,/g, "")) * (units[m[2]?.toLowerCase()] ?? 1));
    return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

// A short message in the corner. Tap it to close it early.
function toast(text, kind = "") {
    const el = h("div", { class: `toast ${kind}`, onclick: () => dismiss(el) }, icon(kind === "err" ? "alert" : "check", 16), h("div", { text }));
    $("#toasts").append(el);
    setTimeout(() => dismiss(el), kind === "err" ? 6000 : 3500);
}
function dismiss(el) {
    el.classList.add("leaving");
    setTimeout(() => el.remove(), 200);
}

// Runs an async action from a button: disables it meanwhile, shows errors as a toast.
async function busy(button, fn) {
    if (button) button.disabled = true;
    try {
        return await fn();
    } catch (err) {
        toast(err.message, "err");
    } finally {
        if (button) button.disabled = false;
    }
}

// ---- popup menu (the ⋮ buttons and the message menu) ----
// items: [{ label, icon, onClick, danger }] or "-" for a line
function openMenu(anchor, items) {
    const menu = $("#menu");
    menu.replaceChildren(
        ...items.map((item) =>
            item === "-"
                ? h("hr")
                : h(
                      "button",
                      {
                          class: item.danger ? "danger" : "",
                          onclick: () => {
                              closeMenu();
                              item.onClick();
                          },
                      },
                      item.icon ? icon(item.icon, 16) : null,
                      item.label,
                  ),
        ),
    );
    menu.hidden = false;
    const r = anchor.getBoundingClientRect();
    const left = Math.min(r.left, window.innerWidth - menu.offsetWidth - 8);
    const top = r.bottom + menu.offsetHeight + 8 > window.innerHeight ? r.top - menu.offsetHeight - 4 : r.bottom + 4;
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
    setTimeout(() => document.addEventListener("click", closeMenu, { once: true }));
}
function closeMenu() {
    $("#menu").hidden = true;
}

// ---- dialogs ----
// openDialog({ title, sub, nav, body: [nodes], actions: [{ label, kind, onClick(close) }], wide, onClose })
// `nav`: an optional bar between the title and the body (the Settings tabs).
// `onClose`: runs however the dialog closes (button, ✕, Escape, click outside).
// onClick may be async; if it throws, the error shows as a toast and the dialog stays open.
function openDialog({ title, sub, nav = null, body = [], actions = [], wide = false, onClose = null }) {
    const modal = $("#modal");
    const close = () => {
        modal.hidden = true;
        modal.replaceChildren();
        document.removeEventListener("keydown", onKey);
        onClose?.();
    };
    const onKey = (e) => e.key === "Escape" && close();
    const buttons = actions.map((a) => {
        const b = h("button", { class: `btn ${a.kind ?? ""}`, text: a.label, type: a.submit ? "submit" : "button" });
        b.addEventListener("click", (e) => {
            e.preventDefault();
            busy(b, () => a.onClick(close));
        });
        return b;
    });
    const dialog = h(
        "form",
        { class: `dialog ${wide ? "wide" : ""}`, onsubmit: (e) => e.preventDefault() },
        h(
            "div",
            { class: "dialog-head" },
            h("div", {}, h("h3", { text: title }), sub ? h("div", { class: "muted small", text: sub }) : null),
            h("button", { type: "button", class: "icon-btn", title: "Close", "aria-label": "Close", onclick: () => close() }, icon("x")),
        ),
        nav,
        h("div", { class: "dialog-body" }, body),
        h("div", { class: "dialog-foot" }, buttons),
    );
    modal.replaceChildren(dialog);
    modal.hidden = false;
    modal.onclick = (e) => e.target === modal && close();
    document.addEventListener("keydown", onKey);
    dialog.querySelector("input:not([type=checkbox]), textarea")?.focus();
    return close;
}

// A labelled input: field("Username", h("input", {...}))
// Fills a log box, oldest line at the top and newest at the bottom (like a terminal).
// Stays scrolled to the newest line, unless you've scrolled up to read something.
function fillLog(el, lines) {
    const text = lines.join("\n") || "Nothing yet.";
    if (el.textContent === text) return;
    const first = !el.dataset.filled;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
    el.textContent = text;
    el.dataset.filled = "1";
    if (first || atBottom) el.scrollTop = el.scrollHeight;
}

const field = (label, input, hint) => h("div", {}, h("label", { text: label }), input, hint ? h("div", { class: "hint", text: hint }) : null);
// A checkbox with a title and a description.
const switchRow = (input, title, desc) => h("label", { class: "switch" }, input, h("span", {}, h("b", { text: title }), desc ? h("span", { class: "d", text: desc }) : null));

// =====================================================================================
// 2. state + preferences
// =====================================================================================

const S = {
    accounts: [], // [{ id, username, loggedOut, aiEnabled, aiActive, pinSet, llMail, needsYou, ... }]
    settings: null, // global settings (secrets masked)
    packages: {},
    priceList: "",
    defaultSystem: "",
    toolInfo: {},
    threads: {}, // account id -> [{ id, username, at, unread, last, online, lead }]
};

// Preferences of this browser only (saved in localStorage).
const PREFS_KEY = "llcu.prefs";
const prefs = (() => {
    const fallback = { selected: null, split: { on: false, dir: "cols", ids: [] }, sound: true, browser: false, theme: "system", muted: [] };
    try {
        return { ...fallback, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
    } catch {
        return fallback;
    }
})();
const savePrefs = () => {
    try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
        // private mode: preferences just won't be remembered
    }
};

// Theme: "system" follows the device, "light" / "dark" always use that one. (theme.js applies it on load.)
function applyTheme(theme) {
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
}

const accountById = (id) => S.accounts.find((a) => a.id === id);

// Accounts whose notifications are muted on this device (no sound, pop-up or ringing; unread counts still update).
const isMuted = (id) => (prefs.muted ?? []).includes(id);
function toggleMute(id) {
    prefs.muted = isMuted(id) ? prefs.muted.filter((x) => x !== id) : [...(prefs.muted ?? []), id];
    savePrefs();
    renderSidebar();
    for (const pane of panes.values()) pane.renderHead();
    // Keep the switch in that account's Settings tab in step if it's open.
    for (const input of document.querySelectorAll(`input[data-mute="${CSS.escape(id)}"]`)) input.checked = !isMuted(id);
    toast(isMuted(id) ? `Notifications muted for ${accountById(id)?.username} on this device` : `Notifications on for ${accountById(id)?.username}`);
}

// "Ringing": for a few seconds after a ding, the account that dinged shows moving sound bars
// (in the sidebar and on its pane), so you can see where the sound came from.
const ringing = new Map(); // account id -> timer
function ring(id) {
    clearTimeout(ringing.get(id));
    ringing.set(id, setTimeout(() => (ringing.delete(id), redrawRinging()), 6000));
    redrawRinging();
}
function redrawRinging() {
    renderSidebar();
    for (const pane of panes.values()) pane.renderHead();
}
// The moving sound bars.
const waves = () => h("span", { class: "waves", title: "Just dinged", "aria-label": "New message" }, h("i"), h("i"), h("i"), h("i"));
const panes = new Map(); // account id -> Pane

// =====================================================================================
// 3. website login + start-up
// =====================================================================================

let started = false;

function showLogin() {
    $("#app").hidden = true;
    $("#login").hidden = false;
    $("#loginPass").focus();
    events?.close();
}

$("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("#loginErr");
    err.hidden = true;
    try {
        await api("/login", { method: "POST", body: { password: $("#loginPass").value } });
        $("#loginPass").value = "";
        await start();
    } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
    }
});

async function start() {
    $("#login").hidden = true;
    $("#app").hidden = false;
    await refreshState();
    await Promise.all(S.accounts.map((a) => loadThreads(a.id)));
    connectEvents();
    if (!started) {
        started = true;
        bindChrome();
    }
}

// Loads accounts + settings and redraws.
async function refreshState() {
    const data = await api("/state");
    Object.assign(S, { accounts: data.accounts, settings: data.settings, packages: data.packages, priceList: data.priceList, defaultSystem: data.defaultSystem, toolInfo: data.toolInfo });
    for (const [id, pane] of panes) {
        if (!accountById(id)) {
            pane.destroy();
            panes.delete(id);
        }
    }
    renderLayout();
    for (const pane of panes.values()) pane.renderHead();
}

async function loadThreads(id) {
    try {
        const data = await api(`/accounts/${id}/threads`);
        S.threads[id] = data.threads;
        panes.get(id)?.renderThreads();
        renderSidebar();
    } catch {
        // shown again on the next live update
    }
}

// Buttons that are always on screen.
function bindChrome() {
    // <span data-icon="plus"> placeholders in index.html become real icons.
    for (const el of document.querySelectorAll("[data-icon]")) el.replaceWith(icon(el.dataset.icon, Number(el.dataset.size) || 18));
    $("#addAccountBtn").onclick = () => addAccountDialog();
    $("#addFirstBtn").onclick = () => addAccountDialog();
    $("#settingsBtn").onclick = () => settingsDialog();
    // Start / stop jobs on every account at once. Greyed out when there's nothing to start / stop.
    const allJobs = (what) => async (e) => {
        const button = e.currentTarget;
        await busy(button, async () => {
            const r = await api(`/jobs/${what}-all`, { method: "POST" });
            const n = what === "start" ? r.started : r.stopped;
            toast(`${what === "start" ? "Started" : "Stopped"} jobs on ${n} account${n === 1 ? "" : "s"}`);
        });
        await refreshState().catch(() => {}); // after busy() re-enabled it: this sets the real greyed-out state
    };
    $("#startAllJobs").onclick = allJobs("start");
    $("#stopAllJobs").onclick = allJobs("stop");
    $("#exitSplitBtn").onclick = () => setSplit(false);
    $("#logoutBtn").onclick = async () => {
        await api("/logout", { method: "POST" }).catch(() => {});
        showLogin();
    };
    $("#closeSidebar").onclick = () => toggleSidebar(false);
    $("#scrim").onclick = () => toggleSidebar(false);
    // Phones fire "resize" when the on-screen keyboard opens/closes, so only re-lay-out when
    // the screen actually crosses the phone/big-screen line.
    let wasBig = bigScreen();
    window.addEventListener("resize", () => {
        if (bigScreen() === wasBig) return;
        wasBig = bigScreen();
        renderLayout();
    });
    // Browsers only allow sound after the first click/tap on the page.
    document.addEventListener("pointerdown", unlockSound, { once: true });
}

function toggleSidebar(open) {
    $("#sidebar").classList.toggle("open", open);
    $("#scrim").hidden = !open;
}

// =====================================================================================
// 4. sidebar + layout
// =====================================================================================

const bigScreen = () => window.matchMedia("(min-width: 900px)").matches;

// Which accounts are on screen right now.
function visibleIds() {
    const ids = S.accounts.map((a) => a.id);
    if (prefs.split.on && bigScreen()) {
        const inSplit = prefs.split.ids.filter((id) => ids.includes(id));
        if (inSplit.length >= 2) return inSplit;
    }
    const selected = ids.includes(prefs.selected) ? prefs.selected : ids[0];
    return selected ? [selected] : [];
}

// Puts the visible panes on screen. Split view: one pane per account, at most 3 side by side
// (left/right) or 3 on top of each other (up/down); more accounts wrap into further columns/rows.
function renderLayout() {
    const ids = visibleIds();
    const box = $("#panes");
    $("#noAccounts").hidden = S.accounts.length > 0;
    for (const [id, pane] of panes) {
        if (ids.includes(id) || !pane.el.isConnected) continue;
        pane.el.remove(); // off screen: stop its polling (it restarts when shown again)
        pane.stopTimers();
    }
    let prev = null;
    for (const id of ids) {
        let pane = panes.get(id);
        if (!pane) panes.set(id, (pane = new Pane(id)));
        const wasShown = pane.el.isConnected;
        // Only move a pane that's out of place: re-inserting one that's already there blurs
        // whatever is focused in it (on phones that closes the keyboard the moment it opens).
        const want = prev ? prev.nextSibling : box.firstChild;
        if (want !== pane.el) box.insertBefore(pane.el, want);
        prev = pane.el;
        if (!wasShown) pane.show();
    }
    const n = Math.max(ids.length, 1);
    const along = Math.min(n, 3);
    const across = Math.ceil(n / 3);
    const rows = prefs.split.dir === "rows" && n > 1;
    box.style.gridTemplateColumns = `repeat(${rows ? across : along}, minmax(0, 1fr))`;
    box.style.gridTemplateRows = `repeat(${rows ? along : across}, minmax(0, 1fr))`;
    box.style.gridAutoFlow = rows ? "column" : "row";
    $("#exitSplitBtn").hidden = ids.length < 2;
    for (const pane of panes.values()) pane.renderHead();
    renderSidebar();
}

function selectAccount(id) {
    if (prefs.split.on && !prefs.split.ids.includes(id)) prefs.split.on = false;
    prefs.selected = id;
    savePrefs();
    renderLayout();
    toggleSidebar(false);
}

// Adds `id` to split view next to what's on screen, in direction "cols" (left/right) or "rows" (up/down).
function splitWith(id, dir) {
    if (!bigScreen()) return toast("Split view needs a bigger screen (a PC or tablet in landscape)");
    const current = visibleIds();
    prefs.split = { on: true, dir, ids: [...new Set([...current, id])] };
    if (prefs.split.ids.length < 2) {
        const other = S.accounts.find((a) => a.id !== id);
        if (!other) return toast("Add a second account to use split view");
        prefs.split.ids = [other.id, id];
    }
    savePrefs();
    renderLayout();
}

function removeFromSplit(id) {
    prefs.split.ids = prefs.split.ids.filter((x) => x !== id);
    if (prefs.split.ids.length < 2) {
        prefs.split.on = false;
        prefs.selected = prefs.split.ids[0] ?? prefs.selected;
    }
    savePrefs();
    renderLayout();
}

function setSplit(on) {
    prefs.split.on = on;
    savePrefs();
    renderLayout();
}

function accountMenu(anchor, acc) {
    const inSplit = prefs.split.on && visibleIds().includes(acc.id) && visibleIds().length > 1;
    const items = [{ label: "Open", icon: "chat", onClick: () => selectAccount(acc.id) }];
    if (S.accounts.length > 1) {
        items.push({ label: "Split left / right", icon: "cols", onClick: () => splitWith(acc.id, "cols") });
        items.push({ label: "Split up / down", icon: "rows", onClick: () => splitWith(acc.id, "rows") });
        if (inSplit) items.push({ label: "Remove from split view", icon: "x", onClick: () => removeFromSplit(acc.id) });
    }
    items.push("-");
    items.push({ label: "Jobs", icon: "jobs", onClick: () => openTab(acc.id, "jobs") });
    items.push({ label: "Account settings", icon: "user", onClick: () => openTab(acc.id, "settings") });
    items.push({ label: isMuted(acc.id) ? "Unmute notifications" : "Mute notifications", icon: isMuted(acc.id) ? "bell" : "bellOff", onClick: () => toggleMute(acc.id) });
    items.push({ label: "Log in again", icon: "login", onClick: () => addAccountDialog(acc.username) });
    items.push("-");
    items.push({ label: "Remove account", icon: "trash", danger: true, onClick: () => removeAccountDialog(acc) });
    openMenu(anchor, items);
}

// Shows an account (if it isn't on screen) and switches its pane to a tab.
function openTab(id, tab) {
    if (!visibleIds().includes(id)) selectAccount(id);
    panes.get(id)?.setTab(tab);
}

const unreadFor = (id) => (S.threads[id] ?? []).reduce((sum, t) => sum + (t.unread || 0), 0);

function renderSidebar() {
    const shown = visibleIds();
    $("#accountList").replaceChildren(
        ...S.accounts.map((acc) => {
            const unread = unreadFor(acc.id);
            // The dot on the avatar: green = AI on, grey = AI off, red = logged out.
            const dot = acc.loggedOut ? "st-out" : acc.aiActive ? "st-on" : "st-off";
            const sub = acc.loggedOut ? "Logged out" : [acc.balance != null ? balanceShort(acc.balance) : null, acc.aiActive ? "AI on" : "AI off", acc.jobsRunning ? "jobs running" : null, shown.length > 1 && shown.includes(acc.id) ? "in split view" : null].filter(Boolean).join(" · ");
            const more = h("button", { class: "icon-btn more", title: "More", "aria-label": `More for ${acc.username}` }, icon("more"));
            more.addEventListener("click", (e) => {
                e.stopPropagation();
                accountMenu(more, acc);
            });
            return h(
                "div",
                { class: `acct ${shown.includes(acc.id) ? "on" : ""} ${ringing.has(acc.id) ? "ringing" : ""}`, onclick: () => selectAccount(acc.id) },
                avatar(acc.username, dot),
                h(
                    "div",
                    { class: "meta" },
                    h(
                        "div",
                        { class: "name" },
                        h("span", { text: acc.username }),
                        ringing.has(acc.id) ? waves() : null,
                        isMuted(acc.id) ? h("span", { class: "muted-ic", title: "Notifications muted on this device" }, icon("bellOff", 13)) : null,
                    ),
                    h("div", { class: `sub ${acc.loggedOut ? "bad" : ""}`, title: sub, text: sub })),
                acc.needsYou ? h("span", { class: "badge warn", title: "Chats that need you", text: acc.needsYou }) : null,
                unread ? h("span", { class: "badge", title: "Unread messages", text: unread }) : null,
                more,
            );
        }),
    );
    const aiCount = S.accounts.filter((a) => a.aiActive).length;
    // Only accounts switched on in Settings → Jobs count for the two buttons.
    const allowed = S.accounts.filter((a) => !S.settings.allJobsSkip.includes(a.id));
    $("#startAllJobs").disabled = !allowed.some((a) => !a.loggedOut && !a.jobsRunning);
    $("#stopAllJobs").disabled = !allowed.some((a) => a.jobsRunning);
    $("#aiStatus").textContent = aiCount ? `AI on for ${aiCount} of ${S.accounts.length}` : "AI is off";
    const total = S.accounts.reduce((sum, a) => sum + unreadFor(a.id), 0);
    document.title = total ? `(${total}) LLCU` : "LLCU";
}

// =====================================================================================
// 5. Pane: one account
// =====================================================================================

const STAGE_PILL = {
    pitching: ["Pitching", ""],
    chatting: ["AI chatting", "ok"],
    sending_rest: ["Paying out", "warn"],
    completed: ["Order done", "ok"],
    needs_attention: ["Needs you", "warn"],
    ignored: ["Ignored 24h", "grey"],
    expired: ["Quiet", "grey"],
    blocked: ["Blocked", "bad"],
};

class Pane {
    constructor(id) {
        this.id = id;
        this.tab = "chats";
        this.peer = null; // the open chat's person id
        this.peerName = "";
        this.filter = "all";
        this.query = "";
        this.messages = [];
        this.chatInfo = null; // { blocked, lead, transfer }
        this.lastThreadAt = 0;
        this.transferText = "";
        this.timers = [];
        this.loadToken = 0;
        this.loadsRunning = 0; // chat reloads in progress (any cause): the ⟳ button spins meanwhile
        this.spinUntil = 0; // ...and for at least a moment, so a fast reload is still visible
        // Messages you sent from this page that Lagos Life hasn't shown back yet:
        // [{ peer, body, reply, state: "sending" | "sent" | "failed", knownIds }]
        this.outbox = [];
        this.sendChain = Promise.resolve(); // sends go out one at a time, in order

        this.head = h("div", { class: "pane-head" });
        this.warn = h("div");
        this.body = h("div", { class: "pane-body" });
        this.nav = h("nav", { class: "bottom-nav" }); // phones only: the tabs at the bottom
        this.el = h("section", { class: "pane" }, this.head, this.warn, this.body, this.nav);
    }

    get acc() {
        return accountById(this.id);
    }

    show() {
        this.renderHead();
        this.renderTab();
    }

    destroy() {
        this.stopTimers();
        this.el.remove();
    }

    stopTimers() {
        for (const t of this.timers) clearInterval(t);
        this.timers = [];
    }

    every(ms, fn) {
        fn();
        this.timers.push(setInterval(fn, ms));
    }

    setTab(tab) {
        this.tab = tab;
        this.renderHead();
        this.renderTab();
        this.syncReading();
    }

    // Marks the pane while a chat is open, so phones can hide the bottom tabs and give the chat the room.
    syncReading() {
        this.el.classList.toggle("reading", this.tab === "chats" && Boolean(this.peer));
    }

    renderHead() {
        const acc = this.acc;
        if (!acc) return;
        const split = visibleIds().length > 1;
        const phone = !bigScreen();
        const tabs = [["chats", "Chats", "chat"], ["jobs", "Jobs", "jobs"], ["settings", "Settings", "user"], ["activity", "Activity", "activity"]];
        const tabButtons = tabs.map(([key, label, ic]) =>
            h("button", { class: `tab ${this.tab === key ? "on" : ""}`, title: label, "aria-label": label, onclick: () => this.setTab(key) }, icon(ic, phone ? 20 : 15), h("span", { text: label })),
        );
        const more = h("button", { class: "icon-btn", title: "More", "aria-label": "More" }, icon("more"));
        more.addEventListener("click", (e) => {
            e.stopPropagation();
            accountMenu(more, acc);
        });
        this.head.replaceChildren(
            ...[
                // Phones: a pulsing dot on ☰ when another account (not on screen) just dinged.
                h("button", { class: `icon-btn only-mobile ${[...ringing.keys()].some((id) => !visibleIds().includes(id)) ? "ring-dot" : ""}`, title: "Accounts", "aria-label": "Accounts", onclick: () => toggleSidebar(true) }, icon("menu", 20)),
                h(
                    "div",
                    { class: "title" },
                    avatar(acc.username, "sm"),
                    h("span", { text: acc.username }),
                    ringing.has(acc.id) ? waves() : null,
                    isMuted(acc.id) ? h("span", { class: "muted-ic", title: "Notifications muted on this device" }, icon("bellOff", 14)) : null,
                ),
                acc.loggedOut ? h("span", { class: "pill bad dot", text: "Logged out" }) : h("span", { class: `pill dot ${acc.aiActive ? "ok" : "grey"}`, text: acc.aiActive ? "AI on" : "AI off" }),
                acc.balance != null ? h("span", { class: "pill balance", title: balanceFull(acc) }, icon("wallet", 13), balanceShort(acc.balance)) : null,
                h("div", { class: "spacer" }),
                phone ? null : h("div", { class: "tabs" }, tabButtons), // big screens: tabs in the header
                more,
                split ? h("button", { class: "icon-btn", title: "Remove from split view", "aria-label": "Remove from split view", onclick: () => removeFromSplit(this.id) }, icon("x")) : null,
            ].filter(Boolean),
        );
        this.nav.hidden = !phone;
        this.nav.replaceChildren(...(phone ? tabButtons : []));
        // A logged-out account can't do anything until you log in again.
        this.warn.replaceChildren(
            acc.loggedOut
                ? h(
                      "div",
                      { class: "banner bad pane-warn" },
                      icon("alert", 16),
                      h("span", { text: "Lagos Life logged this account out." }),
                      h("button", { class: "btn sm", onclick: () => addAccountDialog(acc.username) }, icon("login", 14), "Log in again"),
                  )
                : "",
        );
    }

    renderTab() {
        this.stopTimers();
        const view = { chats: () => this.chatsView(), jobs: () => this.jobsView(), settings: () => this.settingsView(), activity: () => this.activityView() }[this.tab];
        this.body.replaceChildren(view());
    }

    // ---------------- Chats tab ----------------

    chatsView() {
        this.searchInput = h("input", { placeholder: "Search chats or find a player…", value: this.query, type: "search" });
        let debounce;
        this.searchInput.addEventListener("input", () => {
            this.query = this.searchInput.value.trim();
            this.renderThreads();
            clearTimeout(debounce);
            debounce = setTimeout(() => this.searchPlayers(), 450);
        });
        this.filtersEl = h("div", { class: "filters" });
        this.resultsEl = h("div", { class: "search-results" });
        this.threadsEl = h("div", { class: "threads" });
        this.cv = h("div", { class: "cv" });
        this.chatsEl = h(
            "div",
            { class: `chats ${this.peer ? "reading" : ""}` },
            h("div", { class: "tl" }, h("div", { class: "tl-top" }, h("div", { class: "search" }, icon("search", 16), this.searchInput), this.filtersEl), this.resultsEl, this.threadsEl),
            this.cv,
        );
        this.renderThreads();
        this.renderConversation();
        if (this.peer) this.loadMessages(true);
        // Safety net: reload the open chat now and then, in case a live update was missed.
        this.timers.push(setInterval(() => this.peer && this.loadMessages(false, { quiet: true }), 20_000));
        return this.chatsEl;
    }

    renderThreads() {
        if (!this.threadsEl || this.tab !== "chats") return; // the Chats tab isn't open
        const all = S.threads[this.id];
        const counts = {
            all: all?.length ?? 0,
            unread: all?.filter((t) => t.unread).length ?? 0,
            needs: all?.filter((t) => t.lead?.stage === "needs_attention").length ?? 0,
            paused: all?.filter((t) => t.lead?.aiPaused).length ?? 0,
        };
        const filters = [["all", "All"], ["unread", "Unread"], ["needs", "Needs you"], ["paused", "AI paused"]];
        this.filtersEl.replaceChildren(
            ...filters.map(([key, label]) =>
                h("button", { class: `filter ${this.filter === key ? "on" : ""}`, onclick: () => ((this.filter = key), this.renderThreads()) }, label, key !== "all" && counts[key] ? h("i", { text: counts[key] }) : null),
            ),
        );
        if (!all) {
            // Not loaded yet: grey placeholder rows (or why there's nothing).
            if (this.acc?.loggedOut) return this.threadsEl.replaceChildren(h("div", { class: "list-note", text: "Log in again to see chats." }));
            const skeleton = () => h("div", { class: "skel" }, h("div", { class: "av" }), h("div", { class: "lines" }, h("div"), h("div")));
            return this.threadsEl.replaceChildren(...Array.from({ length: 6 }, skeleton));
        }

        const q = this.query.toLowerCase();
        const list = all.filter((t) => {
            if (q && !`${t.username} ${t.name ?? ""}`.toLowerCase().includes(q)) return false;
            if (this.filter === "unread") return t.unread > 0;
            if (this.filter === "needs") return t.lead?.stage === "needs_attention";
            if (this.filter === "paused") return Boolean(t.lead?.aiPaused);
            return true;
        });
        const aiOn = this.acc?.aiActive;
        this.threadsEl.replaceChildren(
            ...(list.length
                ? list.map((t) => {
                      const lead = t.lead;
                      let pill = null;
                      if (lead?.aiPaused) pill = h("span", { class: "pill grey", text: "AI paused" });
                      else if (lead && aiOn && STAGE_PILL[lead.stage] && lead.stage !== "chatting") pill = h("span", { class: `pill ${STAGE_PILL[lead.stage][1]}`, text: STAGE_PILL[lead.stage][0] });
                      const preview = `${t.last?.mine ? "You: " : ""}${t.last?.body ?? ""}`;
                      return h(
                          "div",
                          { class: `thread ${t.id === this.peer ? "on" : ""} ${t.unread ? "unread" : ""}`, onclick: () => this.openChat(t.id, t.username) },
                          avatar(t.username, t.online ? "online" : ""),
                          h(
                              "div",
                              { class: "body" },
                              h("div", { class: "top" }, h("span", { class: "who", text: t.username }), h("span", { class: "time", text: shortTime(t.at) })),
                              h("div", { class: "bot" }, isTypingTo(this.id, t.id) ? h("span", { class: "prev typing", text: "typing…" }) : h("span", { class: "prev", text: preview }), pill, t.unread ? h("span", { class: "badge", text: t.unread }) : null),
                          ),
                      );
                  })
                : [h("div", { class: "list-note", text: q ? "No chats match. Players matching your search show above." : this.filter === "all" ? "No chats yet." : "Nothing here." })]),
        );
    }

    // Players matching the search box, to start a new chat with.
    async searchPlayers() {
        const q = this.query;
        if (q.length < 2) return this.resultsEl.replaceChildren();
        try {
            const { players } = await api(`/accounts/${this.id}/players?q=${encodeURIComponent(q)}`);
            if (q !== this.query) return; // the search changed meanwhile
            const known = new Set((S.threads[this.id] ?? []).map((t) => t.id));
            const fresh = players.filter((p) => !known.has(p.id));
            this.resultsEl.replaceChildren(
                ...fresh.map((p) =>
                    h("div", { class: "thread", onclick: () => this.openChat(p.id, p.username) }, avatar(p.username), h("div", { class: "body" }, h("div", { class: "who", text: p.username }), h("div", { class: "prev", text: "Start a new chat" }))),
                ),
            );
        } catch {
            this.resultsEl.replaceChildren();
        }
    }

    openChat(peer, username) {
        if (this.tab !== "chats") this.setTab("chats");
        // Already open (e.g. tapping a pop-up for this same chat): don't rebuild it, which would
        // jump to the first message and drop what you're typing.
        if (peer === this.peer && this.msgsEl?.isConnected) {
            this.msgsEl.scrollTo({ top: this.msgsEl.scrollHeight, behavior: "smooth" });
            if (!this.input.disabled) this.input.focus();
            return;
        }
        this.peer = peer;
        this.peerName = username;
        this.messages = [];
        this.chatInfo = null;
        this.transferText = "";
        this.replyTo = null; // the message being quoted: { id, body, mine }
        this.selected = null; // select mode: a Set of your message ids picked for deleting
        this.lastThreadAt = (S.threads[this.id] ?? []).find((t) => t.id === peer)?.at ?? 0;
        this.chatsEl?.classList.add("reading");
        this.syncReading();
        this.renderThreads();
        this.renderConversation();
        this.loadMessages(true);
    }

    closeChat() {
        this.peer = null;
        this.chatsEl?.classList.remove("reading");
        this.syncReading();
        this.renderThreads();
        this.renderConversation();
    }

    // Builds the right-hand side: header, messages, composer.
    renderConversation() {
        if (!this.cv) return;
        if (!this.peer) {
            this.cv.replaceChildren(
                h("div", { class: "empty" }, h("div", {}, h("div", { class: "empty-art", style: "margin:auto" }, icon("chat", 34)), h("b", { text: "Pick a chat" }), h("div", { class: "small", text: "Or search for a player to start a new one." }))),
            );
            return;
        }
        this.cvHead = h("div", { class: "cv-head" });
        this.cvBanner = h("div");
        this.msgsEl = h("div", { class: "msgs" });
        // "Jump to the newest message", shown while you're scrolled up.
        this.jumpBtn = h("button", { class: "jump", title: "Newest messages", "aria-label": "Newest messages", hidden: true, onclick: () => this.msgsEl.scrollTo({ top: this.msgsEl.scrollHeight, behavior: "smooth" }) }, icon("down"));
        this.msgsEl.addEventListener("scroll", () => this.syncJump(), { passive: true });
        this.transferEl = h("div");
        this.input = h("textarea", { rows: 1, placeholder: "Type a message…", maxlength: 2000 });
        this.input.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                this.send();
            } else if (e.key === "Escape" && this.replyTo) {
                e.preventDefault();
                this.cancelReply();
            }
        });
        this.input.addEventListener("input", () => {
            this.input.style.height = "auto";
            this.input.style.height = `${Math.min(this.input.scrollHeight, 140)}px`;
        });
        this.sendBtn = h("button", { class: "btn primary send-btn", title: "Send (Enter)", "aria-label": "Send", onclick: () => this.send() }, icon("send", 18));
        this.replyBar = h("div");
        this.composeEl = h("div", { class: "compose" }, this.input, this.sendBtn);
        this.selectBar = h("div", { class: "selectbar", hidden: true });
        this.cv.replaceChildren(
            this.cvHead,
            this.cvBanner,
            h("div", { class: "msgs-wrap" }, this.msgsEl, this.jumpBtn),
            this.transferEl,
            h("div", { class: "footer" }, this.replyBar, this.composeEl, this.selectBar),
        );
        this.renderReplyBar();
        this.renderSelectBar();
        this.renderCvHead();
        this.renderMessages(true);
    }

    syncJump() {
        const box = this.msgsEl;
        if (box) this.jumpBtn.hidden = box.scrollHeight - box.scrollTop - box.clientHeight < 200;
    }

    renderCvHead() {
        if (!this.cvHead || !this.peer) return;
        const acc = this.acc;
        const thread = (S.threads[this.id] ?? []).find((t) => t.id === this.peer);
        const lead = this.chatInfo?.lead ?? thread?.lead ?? null;
        const blocked = this.chatInfo?.blocked;

        // AI state + the Pause / Resume button.
        const btn = (cls, ic, label, onclick, extra = {}) => h("button", { class: `btn sm ${cls}`, title: label, onclick, ...extra }, icon(ic, 14), label);
        let pill;
        let aiBtn = null;
        if (!acc?.aiActive) pill = h("span", { class: "pill grey", title: "Add a Gemini key and switch the AI on in this account's Settings tab", text: "AI off" });
        else if (lead?.aiPaused) {
            pill = h("span", { class: "pill grey", text: "AI paused" });
            aiBtn = btn("primary", "play", "Resume AI", () => resumeAiDialog(this));
        } else if (lead && ["needs_attention", "ignored", "expired", "blocked"].includes(lead.stage)) {
            pill = h("span", { class: `pill ${STAGE_PILL[lead.stage][1]}`, text: STAGE_PILL[lead.stage][0] });
            aiBtn = btn("primary", "play", "Resume AI", () => resumeAiDialog(this));
        } else {
            pill = h("span", { class: `pill ${lead ? STAGE_PILL[lead.stage]?.[1] ?? "ok" : "ok"}`, text: lead ? STAGE_PILL[lead.stage]?.[0] ?? "AI on" : "AI on" });
            aiBtn = btn("", "pause", "Pause AI", (e) => busy(e.currentTarget, () => this.setAI(false)));
        }
        const typing = isTypingTo(this.id, this.peer);
        const sub = [typing ? "typing…" : thread?.online ? "online" : null, lead?.package ? `order: ${sizeLabel(lead.package)}` : null].filter(Boolean).join(" · ");
        this.cvHead.replaceChildren(
            h("button", { class: "icon-btn back", title: "Back", "aria-label": "Back to chats", onclick: () => this.closeChat() }, icon("back", 20)),
            avatar(this.peerName, thread?.online ? "online" : ""),
            h("div", { class: "who" }, h("b", { text: this.peerName }), h("span", { class: typing ? "on typing" : thread?.online ? "on" : "", text: sub })),
            h(
                "div",
                { class: "cv-actions" },
                h("button", { type: "button", class: `icon-btn refresh-chat ${this.isSpinning() ? "spinning" : ""}`, title: "Refresh chat", "aria-label": "Refresh chat", disabled: this.refreshing, onclick: () => this.refreshChat() }, icon("refresh", 17)),
                pill,
                aiBtn,
                btn("", "wallet", "Send coins", () => sendCoinsDialog(this), { disabled: acc?.loggedOut || blocked }),
                btn("danger", "block", "Block", () => blockDialog(this), { disabled: acc?.loggedOut }),
            ),
        );
        this.cvBanner.replaceChildren(
            blocked
                ? h("div", { class: "banner bad cv-banner" }, icon("alert", 16), h("span", { text: "This person blocked this account. Messages can't be sent." }))
                : lead?.stage === "needs_attention" && lead.note
                  ? h("div", { class: "banner warn cv-banner" }, icon("alert", 16), h("span", { text: `Needs you: ${lead.note}` }))
                  : "",
        );
        this.transferEl.replaceChildren(this.transferText ? h("div", { class: "banner info transfer-line" }, icon("wallet", 16), h("span", { text: this.transferText })) : "");
        const disabled = Boolean(acc?.loggedOut || blocked);
        this.input.disabled = disabled;
        this.sendBtn.disabled = disabled;
    }

    // Loads the open chat's messages. `toEnd`: scroll to the newest message.
    // throwErrors: for the Refresh button, which shows the error instead.
    // quiet: don't spin the ⟳ button (the 20s background check, and retries after the first reload).
    async loadMessages(toEnd, { throwErrors = false, quiet = false } = {}) {
        const peer = this.peer;
        const token = ++this.loadToken;
        if (!quiet) {
            this.loadsRunning++;
            this.showSpin();
        }
        try {
            const data = await api(`/accounts/${this.id}/chat/${encodeURIComponent(peer)}`);
            if (token !== this.loadToken || peer !== this.peer) return; // another chat was opened meanwhile
            this.messages = data.messages;
            this.pruneOutbox(peer);
            this.chatInfo = { blocked: data.blocked, lead: data.lead, transfer: data.transfer };
            if (data.transfer && !this.transferText) this.transferText = `Sending ${naira(data.transfer.amount)}… (${naira(data.transfer.sent)} sent so far)`;
            this.renderCvHead();
            this.renderMessages(toEnd);
        } catch (err) {
            if (throwErrors) throw err;
            if (token === this.loadToken && this.msgsEl && !this.messages.length) this.msgsEl.replaceChildren(h("div", { class: "list-note", text: err.message }));
        } finally {
            if (!quiet) {
                this.loadsRunning--;
                this.syncSpin();
            }
        }
    }

    // The ⟳ button spins when the chat reloads because something happened: your Refresh, a new message,
    // a send, the AI or jobs writing. At least 0.8s, so you notice even a quick reload. The 20s background
    // check and the follow-up retries are quiet, so it doesn't spin non-stop on a slow connection.
    isSpinning() {
        return this.refreshing || this.loadsRunning > 0 || Date.now() < this.spinUntil;
    }

    showSpin() {
        this.spinUntil = Math.max(this.spinUntil, Date.now() + 800);
        this.syncSpin();
    }

    // Puts the spinning look on the button (without redrawing the header), and takes it off once done.
    syncSpin() {
        const spinning = this.isSpinning();
        this.cvHead?.querySelector(".refresh-chat")?.classList.toggle("spinning", spinning);
        clearTimeout(this.spinTimer);
        if (spinning && !this.refreshing && this.loadsRunning === 0) this.spinTimer = setTimeout(() => this.syncSpin(), this.spinUntil - Date.now() + 10);
    }

    // The ⟳ button in the chat header: if the chat looks wrong, load it again from Lagos Life,
    // plus the chat list. Your messages that were already sent are taken from Lagos Life too.
    async refreshChat() {
        const peer = this.peer;
        if (!peer || this.refreshing) return;
        this.refreshing = true; // the header can redraw meanwhile, so the spinning state lives here
        this.renderCvHead();
        try {
            clearTimeout(this.reloadSoon);
            this.outbox = this.outbox.filter((o) => o.peer !== peer || o.state !== "sent"); // keep "sending…" and failed ones
            await Promise.all([this.loadMessages(true, { throwErrors: true }), loadThreads(this.id)]);
            if (this.peer === peer) toast("Chat refreshed");
        } catch (err) {
            toast(`Couldn't refresh: ${err.message}`, "err");
        } finally {
            this.refreshing = false;
            if (this.cvHead) this.renderCvHead();
            this.syncSpin();
        }
    }

    renderMessages(toEnd) {
        if (!this.msgsEl) return;
        if (this.selected) {
            const still = new Set(this.messages.filter(canManage).map((m) => m.id));
            for (const id of this.selected) if (!still.has(id)) this.selected.delete(id);
            this.renderSelectBar();
        }
        const box = this.msgsEl;
        const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
        const keepTop = box.scrollTop; // emptying the box below resets it to the top
        const nodes = [];
        let lastDay = null;
        let prev = null; // the message bubble before this one (null after a day label or a note)
        // Your not-yet-confirmed messages go last, drawn like your other messages but with a clock.
        const pending = this.outbox.filter((o) => o.peer === this.peer).map((o) => ({ mine: true, body: o.body, at: o.at, reply: o.reply, out: o }));
        for (const m of [...this.messages, ...pending]) {
            const day = new Date(m.at).toDateString();
            if (day !== lastDay) {
                nodes.push(h("div", { class: "day", text: dayLabel(m.at) }));
                lastDay = day;
                prev = null;
            }
            if (m.social) {
                nodes.push(h("div", { class: "note", text: m.body }));
                prev = null;
                continue;
            }
            // Messages from the same side within 5 minutes stick together as one group.
            const first = !prev || prev.mine !== m.mine || m.at - prev.at > 5 * 60_000;
            const side = m.mine ? "me" : "them";
            // A deleted message keeps its place, as "Message deleted".
            if (m.deleted) {
                nodes.push(
                    h(
                        "div",
                        { class: `mrow ${side} ${first ? "first" : ""}`, "data-id": m.id ?? "" },
                        h("div", { class: `m ${side} deleted ${first ? "first" : ""}` }, h("span", { class: "del-text" }, icon("block", 13), "Message deleted"), h("small", {}, clock(m.at))),
                    ),
                );
                prev = m;
                continue;
            }
            // A quoted message sits on top; tapping it scrolls to the original.
            const quote = m.reply
                ? h(
                      "button",
                      { type: "button", class: "quote", title: "Show this message", onclick: () => this.jumpToMessage(m.reply.id) },
                      h("b", { text: m.reply.mine ? "You" : this.peerName }),
                      h("span", { text: m.reply.body }),
                  )
                : null;
            const bubble = h(
                "div",
                { class: `m ${side} ${first ? "first" : ""}` },
                quote,
                m.body,
                m.out ? this.outboxStatus(m.out) : h("small", { title: m.mine ? (m.seen ? "Seen" : "Sent") : null }, m.edited ? h("span", { class: "edited", text: "edited" }) : null, clock(m.at), m.mine ? icon(m.seen ? "checks" : "check", 13) : null),
            );
            if (m.out) {
                bubble.classList.add(m.out.state);
                if (m.out.state === "failed") bubble.addEventListener("click", () => this.retrySend(m.out));
            }
            // The bubble plus its "quote this" arrow (shown on hover). Phones: swipe the bubble right instead.
            const quoteBtn = m.id
                ? h("button", { type: "button", class: "mreply", title: "Quote this message", "aria-label": "Quote this message", onclick: () => this.startReply(m) }, icon("reply", 16))
                : m.out?.state === "failed"
                  ? h("button", { type: "button", class: "mreply show", title: "Discard this message", "aria-label": "Discard this message", onclick: () => this.discardSend(m.out) }, icon("x", 16))
                  : null;
            // The message menu (Quote, plus Edit / Delete / Select on your own): PC = right-click the bubble,
            // phone = press and hold it.
            const own = canManage(m);
            const row = h("div", { class: `mrow ${side} ${first ? "first" : ""}`, "data-id": m.id ?? "" }, bubble, quoteBtn);
            if (this.selected) {
                // Select mode: tap your messages to pick them; nothing else reacts.
                if (own) {
                    row.classList.add("selectable");
                    if (this.selected.has(m.id)) row.classList.add("selected");
                    row.addEventListener("click", (e) => (e.preventDefault(), e.stopPropagation(), this.toggleSelect(m.id)), true);
                }
            } else if (m.id) {
                swipeToReply(row, () => this.startReply(m));
                bubble.classList.add("has-menu");
                pressAndHold(bubble, () => this.messageMenu(bubble, m));
                // PC: right-click opens our menu instead of the browser's (pressAndHold already blocks it).
                bubble.addEventListener("contextmenu", (e) => {
                    if (!hasMouse()) return;
                    e.stopPropagation();
                    this.messageMenu(bubble, m);
                });
            }
            nodes.push(row);
            prev = m;
        }
        if (!nodes.length) nodes.push(h("div", { class: "list-note", text: this.chatInfo ? "No messages yet. Say hi 👋🏾" : "Loading…" }));
        box.replaceChildren(...nodes);
        box.scrollTop = toEnd || nearBottom ? box.scrollHeight : keepTop;
        this.syncJump();
    }

    // Send: the message shows at once with a clock, the box clears, and it goes out in the background.
    send() {
        const body = this.input.value.trim();
        if (!body || !this.peer || this.input.disabled) return;
        if (!this.chatInfo) return toast("Wait a moment, the chat is still loading", "err");
        const out = {
            peer: this.peer,
            body,
            reply: this.replyTo, // { id, body, mine } or null
            at: Date.now(),
            state: "sending",
            knownIds: new Set(this.messages.map((m) => m.id)), // to recognise it once Lagos Life shows it back
        };
        this.outbox.push(out);
        this.input.value = "";
        this.input.style.height = "auto";
        this.cancelReply();
        this.input.focus();
        this.renderMessages(true);
        this.deliver(out);
    }

    deliver(out) {
        this.sendChain = this.sendChain.then(async () => {
            try {
                await api(`/accounts/${this.id}/chat/${encodeURIComponent(out.peer)}/send`, { method: "POST", body: { body: out.body, reply: out.reply?.id ?? null } });
                out.state = "sent";
                out.sentAt = Date.now();
            } catch (err) {
                out.state = "failed";
                toast(`Not sent: ${err.message}`, "err");
            }
            if (out.state === "sent") this.showSentInList(out);
            if (this.peer !== out.peer) return;
            this.renderMessages(false);
            if (out.state === "sent") this.reloadAfterSend(out);
        });
    }

    // After you send: reload the chat from Lagos Life straight away. Lagos Life sometimes needs a moment
    // before the new message is in its history, so it reloads again (up to 4 times) until it's there.
    async reloadAfterSend(out, tries = 0) {
        if (this.peer !== out.peer) return;
        clearTimeout(this.reloadSoon); // this load covers the reload the "chat" event would do
        await this.loadMessages(false, { quiet: tries > 0 });
        const stillWaiting = this.outbox.includes(out); // pruneOutbox() drops it once Lagos Life shows it
        if (stillWaiting && tries < 4 && this.peer === out.peer) setTimeout(() => this.reloadAfterSend(out, tries + 1), [800, 1500, 3000, 5000][tries]);
    }

    // The chat list: your sent message becomes the chat's preview and the chat moves to the top.
    showSentInList(out) {
        const list = S.threads[this.id];
        const t = list?.find((x) => x.id === out.peer);
        if (!t) return;
        t.at = Math.max(t.at ?? 0, out.sentAt);
        t.last = { body: out.body, mine: true };
        list.sort((a, b) => b.at - a.at);
        this.renderThreads();
    }

    retrySend(out) {
        if (out.state !== "failed" || this.input?.disabled) return;
        out.state = "sending";
        this.renderMessages(false);
        this.deliver(out);
    }

    discardSend(out) {
        this.outbox = this.outbox.filter((o) => o !== out);
        this.renderMessages(false);
    }

    // After a reload: drop the outbox messages Lagos Life now shows (a new message of yours with the same text).
    pruneOutbox(peer) {
        const claimed = new Set();
        this.outbox = this.outbox.filter((out) => {
            if (out.peer !== peer || out.state === "failed") return true;
            const match = this.messages.find((m) => m.mine && !m.social && m.body === out.body && !out.knownIds.has(m.id) && !claimed.has(m.id));
            if (match) {
                claimed.add(match.id);
                return false;
            }
            // Confirmed sent a while ago but not recognised (e.g. Lagos Life changed the text): trust the server.
            return !(out.state === "sent" && Date.now() - out.sentAt > 15_000);
        });
    }

    // The time + clock / tick / "Not sent" under a message that's on its way.
    outboxStatus(out) {
        if (out.state === "failed") return h("small", { class: "fail" }, icon("alert", 13), "Not sent · tap to retry");
        return h("small", { title: out.state === "sent" ? "Sent" : "Sending…" }, clock(out.at), icon(out.state === "sent" ? "check" : "clock", 13));
    }

    // ---- your messages: edit, delete, select several ----

    // A message's menu (right-click on PC, press and hold on phones). Other people's messages only get Quote.
    messageMenu(anchor, m) {
        const items = [];
        if (!this.input?.disabled) items.push({ label: "Quote", icon: "reply", onClick: () => this.startReply(m) });
        if (canManage(m)) {
            items.push(
                { label: "Edit", icon: "edit", onClick: () => editMessageDialog(this, m) },
                { label: "Select", icon: "select", onClick: () => this.startSelect(m.id) },
                "-",
                { label: "Delete", icon: "trash", danger: true, onClick: () => deleteMessagesDialog(this, [m.id]) },
            );
        }
        if (items.length) openMenu(anchor, items);
    }

    startSelect(id) {
        this.cancelReply();
        this.selected = new Set(id ? [id] : []);
        this.renderSelectBar();
        this.renderMessages(false);
    }

    toggleSelect(id) {
        if (this.selected.has(id)) this.selected.delete(id);
        else this.selected.add(id);
        this.renderSelectBar();
        this.renderMessages(false);
    }

    stopSelect() {
        this.selected = null;
        this.renderSelectBar();
        this.renderMessages(false);
    }

    // In select mode the message box is swapped for "3 selected · Cancel · Delete".
    renderSelectBar() {
        if (!this.selectBar) return;
        const on = Boolean(this.selected);
        this.selectBar.hidden = !on;
        this.composeEl.hidden = on;
        if (!on) return this.selectBar.replaceChildren();
        const n = this.selected.size;
        this.selectBar.replaceChildren(
            h("span", { class: "sel-count", text: n ? `${n} selected` : "Tap your messages to select them" }),
            h("button", { type: "button", class: "btn sm", text: "Cancel", onclick: () => this.stopSelect() }),
            h("button", { type: "button", class: "btn sm danger", disabled: !n, onclick: () => deleteMessagesDialog(this, [...this.selected]) }, icon("trash", 14), n ? `Delete ${n}` : "Delete"),
        );
    }

    // ---- quoting a message ----

    startReply(m) {
        if (this.input?.disabled) return; // blocked / logged out: nothing can be sent
        this.replyTo = { id: m.id, body: m.body, mine: m.mine };
        this.renderReplyBar();
        this.input.focus();
    }

    cancelReply() {
        this.replyTo = null;
        this.renderReplyBar();
    }

    // "Replying to …" above the message box, with ✕ to cancel.
    renderReplyBar() {
        if (!this.replyBar) return;
        const r = this.replyTo;
        // The bar takes room from the messages: if you were at the newest message, stay there.
        const box = this.msgsEl;
        const atBottom = box && box.scrollHeight - box.scrollTop - box.clientHeight < 40;
        this.replyBar.replaceChildren(
            ...(r
                ? [
                      h(
                          "div",
                          { class: "replybar" },
                          icon("reply", 16),
                          h("div", { class: "rb-text" }, h("b", { text: r.mine ? "Quoting yourself" : `Quoting ${this.peerName}` }), h("span", { text: r.body })),
                          h("button", { type: "button", class: "icon-btn", title: "Cancel quote (Esc)", "aria-label": "Cancel quote", onclick: () => this.cancelReply() }, icon("x", 16)),
                      ),
                  ]
                : []),
        );
        if (atBottom) box.scrollTop = box.scrollHeight;
    }

    // Scrolls to a message (when you tap a quote) and makes it flash.
    jumpToMessage(id) {
        const row = id ? this.msgsEl?.querySelector(`.mrow[data-id="${CSS.escape(id)}"]`) : null;
        if (!row) return toast("That message is too far back to show here");
        row.scrollIntoView({ block: "center", behavior: "smooth" });
        row.classList.remove("flash");
        void row.offsetWidth; // restart the animation if it's already flashing
        row.classList.add("flash");
    }

    // Pause (on=false) or resume (on=true) the AI for the open chat.
    async setAI(on, answers) {
        const data = await api(`/accounts/${this.id}/chat/${encodeURIComponent(this.peer)}/ai`, { method: "POST", body: { on, username: this.peerName, answers } });
        this.chatInfo = { ...(this.chatInfo ?? {}), lead: data.lead };
        this.renderCvHead();
        toast(on ? "AI resumed for this chat" : "AI paused for this chat");
    }

    // Live update: the inbox list changed.
    onThreads() {
        this.renderThreads();
        if (!this.peer || this.tab !== "chats" || !this.el.isConnected) return;
        const thread = (S.threads[this.id] ?? []).find((t) => t.id === this.peer);
        if (thread && thread.at > this.lastThreadAt) {
            this.lastThreadAt = thread.at;
            this.catchUp(thread.at);
        }
        this.renderCvHead();
    }

    // The chat list just showed a newer message in the open chat: reload the chat until that message
    // is in it. Lagos Life's chat can be a moment behind its inbox, so one reload isn't always enough.
    async catchUp(at, tries = 0) {
        const peer = this.peer;
        await this.loadMessages(false, { quiet: tries > 0 });
        if (peer !== this.peer || tries >= 5) return; // another chat was opened, or give up (the 20s refresh is still there)
        const newest = this.messages.reduce((max, m) => Math.max(max, m.at ?? 0), 0);
        if (newest < at) setTimeout(() => this.peer === peer && this.catchUp(at, tries + 1), 1500);
    }

    // A message Lagos Life pushed live: into the open chat straight away. One quiet reload a moment
    // later fills in the rest (seen ticks, deleted/edited marks).
    onLiveMessage(peer, m) {
        if (peer !== this.peer || !this.chatInfo) return;
        if (!this.messages.some((x) => x.id === m.id)) {
            this.showSpin(); // something new came in
            this.messages = [...this.messages, m].sort((a, b) => a.at - b.at);
            if (m.mine) this.pruneOutbox(peer);
            this.renderMessages(false);
        }
        this.lastThreadAt = Math.max(this.lastThreadAt, m.at);
        this.onChatChanged(peer, 1_500);
    }

    // Something was sent in this chat (by you on another screen, the AI, the jobs, a transfer): reload it.
    onChatChanged(peer, wait = 300) {
        if (peer !== this.peer) return;
        clearTimeout(this.reloadSoon);
        this.reloadSoon = setTimeout(() => this.peer === peer && this.loadMessages(false), wait);
    }

    onLead(peer, lead) {
        if (peer === this.peer && this.chatInfo) {
            this.chatInfo.lead = lead ? { stage: lead.stage, note: lead.note, aiPaused: lead.aiPaused, package: lead.package } : null;
            this.renderCvHead();
        }
    }

    onTransfer(event) {
        if (event.peer !== this.peer) return;
        this.transferText = event.done && !event.error ? "" : event.text;
        this.renderCvHead();
        if (event.done) setTimeout(() => this.peer === event.peer && this.loadMessages(true), 1500);
    }

    // ---------------- Jobs tab (LL-AUTO-SELL) ----------------

    jobsView() {
        const root = h("div", { class: "scroll" }, h("div", { class: "list-note", text: "Loading…" }));
        let form = null; // built on the first status
        let dirty = false;
        let saveJobs = null; // set by build(): saves the form
        // The bar that appears at the bottom while the form has unsaved changes.
        const saveBar = h("div", { class: "savebar", hidden: true });
        const markDirty = () => {
            dirty = true;
            saveBar.hidden = false;
        };
        const markSaved = () => {
            dirty = false;
            saveBar.hidden = true;
        };
        saveBar.append(
            icon("info", 16),
            h("span", { class: "grow", text: "You have unsaved changes" }),
            h("button", { class: "btn sm", text: "Undo changes", onclick: () => (markSaved(), (form = null), poll()) }),
            h("button", { class: "btn sm primary", text: "Save", onclick: (e) => busy(e.currentTarget, () => saveJobs()) }),
        );

        const statsEl = h("div", { class: "stats" });
        const runbar = h("div", { class: "runbar" });
        const jobsEl = h("div");
        const logsEl = h("div", { class: "logs" });

        const build = (s) => {
            const f = {
                title: h("input", { maxlength: 120, value: s.job.title, oninput: markDirty }),
                fee: h("input", { inputmode: "numeric", value: s.job.fee, oninput: markDirty }),
                hours: h("input", { inputmode: "numeric", value: s.job.hours, oninput: markDirty }),
                recurring: h("input", { type: "checkbox", checked: s.recurring, onchange: markDirty }),
                jobCount: h("input", { inputmode: "numeric", value: s.jobCount, oninput: markDirty }),
                repostAfterMin: h("input", { inputmode: "numeric", value: s.repostAfterMin, oninput: markDirty }),
                stepDelaySec: h("input", { inputmode: "numeric", value: s.stepDelaySec, oninput: markDirty }),
                applicantDelaySec: h("input", { inputmode: "numeric", value: s.applicantDelaySec, oninput: markDirty }),
                pollSec: h("input", { inputmode: "numeric", value: s.pollSec, oninput: markDirty }),
                messages: [...s.messages],
            };
            const feeWords = h("div", { class: "hint" });
            const showFee = () => (feeWords.textContent = Number(f.fee.value) > 0 ? naira(Number(f.fee.value)) : "");
            f.fee.addEventListener("input", showFee);
            showFee();

            const msgList = h("div");
            const drawMessages = () =>
                msgList.replaceChildren(
                    ...f.messages.map((text, i) => {
                        const ta = h("textarea", { rows: 2, maxlength: 500, value: text });
                        ta.addEventListener("input", () => {
                            f.messages[i] = ta.value;
                            markDirty();
                        });
                        return h("div", { class: "msg-edit" }, h("span", { class: "n", text: i + 1 }), ta, h("button", { type: "button", class: "icon-btn", title: "Remove", text: "✕", onclick: () => (f.messages.splice(i, 1), markDirty(), drawMessages()) }));
                    }),
                );
            drawMessages();

            // Saves the whole form (both cards). Used by the save bar and by Start.
            saveJobs = async () => {
                await api(`/accounts/${this.id}/jobs/settings`, {
                    method: "POST",
                    body: {
                        job: { title: f.title.value, fee: Number(f.fee.value), hours: Number(f.hours.value) },
                        recurring: f.recurring.checked,
                        jobCount: Number(f.jobCount.value),
                        repostAfterMin: Number(f.repostAfterMin.value),
                        messages: f.messages,
                        stepDelaySec: Number(f.stepDelaySec.value),
                        applicantDelaySec: Number(f.applicantDelaySec.value),
                        pollSec: Number(f.pollSec.value),
                    },
                });
                markSaved();
                toast("Jobs settings saved");
            };

            return h(
                "div",
                { class: "cards" },
                h(
                    "div",
                    { class: "card" },
                    h("h3", {}, icon("jobs"), "Job"),
                    h("div", { class: "sub", text: "What gets posted on the jobs board" }),
                    field("Job title", f.title),
                    h("div", { class: "row2" }, h("div", {}, h("label", { text: "Fee" }), f.fee, feeWords), field("Hours", f.hours)),
                    switchRow(f.recurring, "Recurring jobs", "Keep jobs open and repost them when nobody new applies."),
                    h("div", { class: "row2" }, field("Jobs kept open", f.jobCount), field("Repost after (minutes)", f.repostAfterMin)),
                    h("div", { class: "hint", text: "Only jobs posted from this app are cancelled when reposting." }),
                ),
                h(
                    "div",
                    { class: "card" },
                    h("h3", {}, icon("chat"), "First messages", h("span", { class: "act" }, h("button", { type: "button", class: "btn sm", text: "+ Add", onclick: () => (f.messages.length < 6 ? (f.messages.push(""), markDirty(), drawMessages()) : toast("At most 6 messages")) }))),
                    h("div", { class: "sub", text: "Sent in order to everyone who applies. After that the AI (if on) takes the chat." }),
                    h("div", { style: "margin-top:10px" }, msgList),
                    h("div", { class: "hint" }, "Write ", h("b", { text: "{name}" }), " to put the applicant's username in."),
                    h("div", { class: "row3" }, field("Gap between messages (s)", f.stepDelaySec), field("Gap between people (s)", f.applicantDelaySec), field("Check every (s)", f.pollSec)),
                ),
                h("div", { class: "card" }, h("h3", {}, icon("list"), "Open jobs", h("span", { class: "act" }, h("button", { class: "btn sm", title: "Refresh", text: "Refresh", onclick: (e) => busy(e.currentTarget, async () => (await api(`/accounts/${this.id}/jobs/refresh`, { method: "POST" }), poll())) }))), jobsEl),
                h("div", { class: "card" }, h("h3", {}, icon("activity"), "Jobs activity"), logsEl),
            );
        };

        const poll = async () => {
            let s;
            try {
                s = await api(`/accounts/${this.id}/jobs`);
            } catch (err) {
                return root.replaceChildren(h("div", { class: "banner bad", text: err.message }));
            }
            if (!form) {
                form = build(s.settings);
                root.replaceChildren(statsEl, runbar, form, saveBar);
            }
            const next = s.nextCycleAt ? `${Math.max(0, Math.round((s.nextCycleAt - Date.now()) / 1000))}s` : "–";
            statsEl.replaceChildren(
                ...[["People messaged", s.stats.messaged], ["Last 24 hours", s.stats.today], ["Open jobs", s.stats.openJobs], ["Next check", next]].map(([k, v]) => h("div", { class: "stat" }, h("div", { class: "k", text: k }), h("div", { class: "v", text: v }))),
            );
            const state = s.stopping ? ["Stopping…", "warn"] : s.running ? ["Running", "ok"] : ["Stopped", "grey"];
            runbar.replaceChildren(
                h("span", { class: `pill dot ${state[1]}`, text: state[0] }),
                s.running
                    ? h("button", { class: "btn", onclick: (e) => busy(e.currentTarget, async () => (await api(`/accounts/${this.id}/jobs/stop`, { method: "POST" }), poll())) }, icon("stop", 15), "Stop")
                    : h("button", { class: "btn primary", onclick: (e) => busy(e.currentTarget, async () => (dirty && (await saveJobs()), await api(`/accounts/${this.id}/jobs/start`, { method: "POST" }), poll(), refreshState())) }, icon("play", 15), "Start"),
                h("button", { class: "btn", onclick: (e) => busy(e.currentTarget, async () => (await api(`/accounts/${this.id}/jobs/post`, { method: "POST" }), toast("Job posted"), poll())) }, icon("plus", 15), "Post job now"),
                s.error ? h("span", { class: "banner warn" }, icon("alert", 16), h("span", { text: s.error })) : "",
            );
            jobsEl.replaceChildren(
                ...(s.openJobs.length
                    ? s.openJobs.map((j) =>
                          h(
                              "div",
                              { class: "job-row" },
                              h("div", { class: "t" }, h("div", { text: j.title }), h("div", { class: "muted small", text: `${j.fee ? naira(j.fee) : ""} · ${j.applicants.length} applicant(s)${j.ours ? " · posted by LLCU" : ""}` })),
                              h("button", { class: "btn sm danger", text: "Cancel", onclick: (e) => busy(e.currentTarget, async () => (await api(`/accounts/${this.id}/jobs/cancel`, { method: "POST", body: { id: j.id } }), poll())) }),
                          ),
                      )
                    : [h("div", { class: "muted", style: "margin-top:10px", text: "No open jobs." })]),
            );
            const lines = s.logs.filter((l) => l.includes("[jobs]")).map((l) => l.replace("[jobs] ", ""));
            fillLog(logsEl, lines.slice(-80));
        };
        this.every(5_000, poll);
        return root;
    }

    // ---------------- Settings tab (this account) ----------------

    settingsView() {
        const acc = this.acc;
        const hasKey = Boolean(acc.geminiKey);
        // This account's own Gemini key (each key has its own limits, so accounts don't slow each other down).
        const geminiKey = h("input", { type: "password", autocomplete: "off", placeholder: hasKey ? `Saved ${acc.geminiKey} (paste to change)` : "Paste this account's Gemini API key" });
        const saveKey = h("button", {
            class: "btn sm primary",
            text: "Save key",
            onclick: (e) =>
                busy(e.currentTarget, async () => {
                    if (!geminiKey.value.trim()) throw new Error("Paste a key first");
                    await api(`/accounts/${this.id}/settings`, { method: "POST", body: { geminiKey: geminiKey.value.trim() } });
                    await refreshState();
                    toast("Gemini key saved for this account");
                    this.renderTab();
                }),
        });
        const testKey = h("button", {
            class: "btn sm",
            text: "Test key",
            onclick: (e) => busy(e.currentTarget, async () => toast(`✓ Gemini answered: ${(await api(`/accounts/${this.id}/test-gemini`, { method: "POST", body: { apiKey: geminiKey.value.trim() } })).reply || "OK"}`)),
        });
        const removeKey = acc.geminiKey
            ? h("button", {
                  class: "btn sm danger",
                  text: "Remove key",
                  onclick: (e) =>
                      busy(e.currentTarget, async () => {
                          await api(`/accounts/${this.id}/settings`, { method: "POST", body: { clearGeminiKey: true } });
                          await refreshState();
                          toast("Key removed: the AI is off for this account until you add one");
                          this.renderTab();
                      }),
              })
            : null;
        const aiSwitch = h("input", { type: "checkbox", checked: acc.aiEnabled });
        aiSwitch.addEventListener("change", () =>
            busy(aiSwitch, async () => {
                await api(`/accounts/${this.id}/settings`, { method: "POST", body: { aiEnabled: aiSwitch.checked } });
                await refreshState();
                toast(aiSwitch.checked ? "AI on for this account" : "AI off for this account");
            }),
        );

        const pin = h("input", { type: "password", inputmode: "numeric", autocomplete: "off", placeholder: acc.pinSet ? "Saved (type to change)" : "Not set" });
        const mailUser = h("input", { type: "email", autocomplete: "off", value: acc.llMail.user, placeholder: "you@gmail.com" });
        const mailPass = h("input", { type: "password", autocomplete: "new-password", placeholder: acc.llMail.password ? `Saved ${acc.llMail.password} (type to change)` : "16-letter Gmail app password" });
        const mailHost = h("input", { value: acc.llMail.host });

        const saveMoney = h("button", {
            class: "btn primary",
            text: "Save",
            onclick: (e) =>
                busy(e.currentTarget, async () => {
                    await api(`/accounts/${this.id}/settings`, { method: "POST", body: { pin: pin.value.trim(), llMail: { user: mailUser.value, password: mailPass.value, host: mailHost.value } } });
                    pin.value = "";
                    mailPass.value = "";
                    await refreshState();
                    toast("Saved");
                    this.renderTab();
                }),
        });
        const testMail = h("button", {
            class: "btn",
            text: "Test mailbox",
            onclick: (e) =>
                busy(e.currentTarget, async () => {
                    await api(`/accounts/${this.id}/test-mail`, { method: "POST" });
                    toast("✓ The mailbox login works");
                }),
        });

        return h(
            "div",
            { class: "scroll" },
            h(
                "div",
                { class: "cards" },
                h(
                    "div",
                    { class: "card" },
                    h("h3", {}, icon("bot"), "AI for this account"),
                    switchRow(aiSwitch, "Let the AI chat for this account", "Every chat gets AI replies unless you press Pause AI in it."),
                    !hasKey ? h("div", { class: "banner warn" }, icon("alert", 16), h("span", { text: "This account has no Gemini key yet, so its AI is off. Add one below." })) : null,
                    field("Gemini API key", geminiKey, "Only this account uses it, with its own limits. Get a key at aistudio.google.com/apikey"),
                    h("div", { class: "save-row" }, removeKey, testKey, saveKey),
                    h("div", { class: "section" }, h("h4", {}, "Notifications")),
                    switchRow(
                        h("input", { type: "checkbox", checked: !isMuted(this.id), "data-mute": this.id, onchange: () => toggleMute(this.id) }),
                        "Notify me about this account",
                        "Sound and pop-ups for its new messages, on this device only. Unread counts still update when it's off.",
                    ),
                ),
                h(
                    "div",
                    { class: "card" },
                    h("h3", {}, icon("wallet"), "Sending coins"),
                    h("div", { class: "sub", text: "Used for paying out orders and for the Send coins button. Never shown again after saving." }),
                    field("Transfer PIN", pin),
                    h("div", { class: "section" }, h("h4", { text: "Lagos Life mailbox (two-step codes)" })),
                    h("div", { class: "sub", text: "When Lagos Life asks for a two-step code to send a big amount, the code is read from this mailbox. For Gmail: turn on 2-step verification, then create an app password." }),
                    field("Email address", mailUser),
                    field("App password", mailPass),
                    field("IMAP server", mailHost, "imap.gmail.com for Gmail"),
                    h("div", { class: "save-row" }, testMail, saveMoney),
                ),
                h(
                    "div",
                    { class: "card" },
                    h("h3", {}, icon("lock"), "Login"),
                    h("div", { class: "sub", text: `Logged in as ${acc.username}${acc.loggedOut ? " (logged out by Lagos Life)" : ""}.` }),
                    h("div", { class: "save-row" }, h("button", { class: "btn", text: "Log in again", onclick: () => addAccountDialog(acc.username) }), h("button", { class: "btn danger", text: "Remove account", onclick: () => removeAccountDialog(acc) })),
                ),
            ),
        );
    }

    // ---------------- Activity tab ----------------

    activityView() {
        const logsEl = h("div", { class: "logs", text: "Loading…" });
        this.every(5_000, async () => {
            try {
                const { logs } = await api(`/accounts/${this.id}/logs`);
                fillLog(logsEl, logs);
            } catch (err) {
                logsEl.textContent = err.message;
            }
        });
        return h("div", { class: "scroll fill" }, h("div", { class: "card" }, h("h3", {}, icon("activity"), "Activity"), h("div", { class: "sub", text: "Newest at the bottom: chats, AI, payments and jobs for this account." }), logsEl));
    }
}

// =====================================================================================
// 6. dialogs
// =====================================================================================

// Add an account, or log one in again (username given).
function addAccountDialog(username = "") {
    const user = h("input", { autocomplete: "off", value: username, readonly: Boolean(username) });
    const pass = h("input", { type: "password", autocomplete: "new-password" });
    openDialog({
        title: username ? `Log in again: ${username}` : "Add a Lagos Life account",
        sub: "The password is only used to log in and is never saved.",
        body: [field("Lagos Life username", user), field("Password", pass)],
        actions: [
            { label: "Cancel", onClick: (close) => close() },
            {
                label: "Log in",
                kind: "primary",
                submit: true,
                onClick: async (close) => {
                    const { account } = await api("/accounts", { method: "POST", body: { username: user.value, password: pass.value } });
                    close();
                    toast(`✓ ${account.username} logged in`);
                    await refreshState();
                    if (!username) selectAccount(account.id);
                    await loadThreads(account.id);
                },
            },
        ],
    });
    (username ? pass : user).focus();
}

function removeAccountDialog(acc) {
    openDialog({
        title: `Remove ${acc.username}?`,
        sub: "LLCU forgets this account: its login, PIN, AI records and jobs settings. Nothing changes on Lagos Life itself. You can add it again later (old AI records won't come back).",
        actions: [
            { label: "Cancel", onClick: (close) => close() },
            {
                label: "Remove",
                kind: "danger",
                onClick: async (close) => {
                    await api(`/accounts/${acc.id}/remove`, { method: "POST" });
                    close();
                    delete S.threads[acc.id];
                    prefs.split.ids = prefs.split.ids.filter((x) => x !== acc.id);
                    prefs.muted = (prefs.muted ?? []).filter((x) => x !== acc.id);
                    savePrefs();
                    await refreshState();
                    toast(`${acc.username} removed`);
                },
            },
        ],
    });
}

// Your own, already-sent, not-deleted text messages can be edited / deleted.
const canManage = (m) => Boolean(m.id && m.mine && !m.social && !m.deleted && !m.out);

// Delete one or several of your messages: asks once. They then show as "Message deleted".
function deleteMessagesDialog(pane, ids) {
    const peer = pane.peer;
    const n = ids.length;
    openDialog({
        title: n > 1 ? `Delete ${n} messages?` : "Delete this message?",
        sub: `They're deleted for ${pane.peerName} too, and show as "Message deleted". This can't be undone.`,
        actions: [
            { label: "Cancel", onClick: (close) => close() },
            {
                label: n > 1 ? `Delete ${n}` : "Delete",
                kind: "danger",
                onClick: async (close) => {
                    const r = await api(`/accounts/${pane.id}/chat/${encodeURIComponent(peer)}/delete`, { method: "POST", body: { ids } });
                    close();
                    if (r.failed.length) toast(`${r.deleted.length} deleted, ${r.failed.length} failed: ${r.failed[0].error}`, "err");
                    else toast(n > 1 ? `${n} messages deleted` : "Message deleted");
                    if (pane.peer !== peer) return;
                    if (pane.selected) pane.stopSelect();
                    pane.loadMessages(false);
                },
            },
        ],
    });
}

// Edit one of your messages.
function editMessageDialog(pane, m) {
    const peer = pane.peer;
    const text = h("textarea", { rows: 4, maxlength: 2000, value: m.body });
    let saveBtn = null;
    // PC: Enter saves, Shift+Enter makes a new line. Phones: Enter is a new line (tap Save).
    text.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.shiftKey || e.isComposing || !hasMouse()) return;
        e.preventDefault();
        saveBtn ??= text.closest(".dialog")?.querySelector(".dialog-foot .btn.primary");
        saveBtn?.click();
    });
    openDialog({
        title: "Edit message",
        sub: `${pane.peerName} sees the new text (Lagos Life may show it as edited).${hasMouse() ? " Enter saves, Shift+Enter makes a new line." : ""}`,
        body: [text],
        actions: [
            { label: "Cancel", onClick: (close) => close() },
            {
                label: "Save",
                kind: "primary",
                onClick: async (close) => {
                    const body = text.value.trim();
                    if (!body) throw new Error("Type the new text (or delete the message instead)");
                    if (body === m.body) return close();
                    await api(`/accounts/${pane.id}/chat/${encodeURIComponent(peer)}/edit`, { method: "POST", body: { id: m.id, body } });
                    close();
                    toast("Message edited");
                    if (pane.peer === peer) pane.loadMessages(false);
                },
            },
        ],
    });
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
}

// The "Block" button in a chat: asks once, then blocks them in Lagos Life and takes the chat off the list.
function blockDialog(pane) {
    const peer = pane.peer;
    const name = pane.peerName; // kept: the pane forgets it once the chat closes
    const lead = pane.chatInfo?.lead;
    const owed = lead?.stage === "sending_rest" ? " Coins still owed to them for an order will NOT be sent." : "";
    openDialog({
        title: `Block ${name}?`,
        sub: `From ${pane.acc.username}. They can't message this account any more, their chat leaves the list, and the AI never writes to them again.${owed} You can unblock them in the game.`,
        actions: [
            { label: "Cancel", onClick: (close) => close() },
            {
                label: "Block",
                kind: "danger",
                onClick: async (close) => {
                    await api(`/accounts/${pane.id}/chat/${encodeURIComponent(peer)}/block`, { method: "POST", body: { username: name } });
                    close();
                    S.threads[pane.id] = (S.threads[pane.id] ?? []).filter((t) => t.id !== peer);
                    if (pane.peer === peer) pane.closeChat();
                    else pane.renderThreads();
                    toast(`${name} blocked`);
                },
            },
        ],
    });
}

// The "₦ Send coins" button in a chat.
function sendCoinsDialog(pane) {
    const acc = pane.acc;
    if (!acc.pinSet) return toast("Save this account's transfer PIN first (Settings tab)", "err");
    const amount = h("input", { placeholder: "e.g. 50b, 1T", autocomplete: "off" });
    const preview = h("div", { class: "banner info", text: "Type an amount." });
    let confirmBtn;
    const update = () => {
        const n = parseAmount(amount.value);
        const parts = n ? Math.ceil(n / 1e12) : 0; // the game allows at most ₦1T per transfer (MAX_CHUNK in lib/config.js)
        preview.textContent = n ? `${naira(n)} to ${pane.peerName}, in ${parts} transfer${parts > 1 ? "s" : ""}${parts > 1 ? ` (about ${Math.ceil(((parts - 1) * 31) / 60)} min, 31s apart)` : ""}.` : "Type an amount like 50b, 1T or 10,000.";
        preview.className = `banner ${n ? "info" : "warn"}`;
        if (confirmBtn) confirmBtn.textContent = n ? `Send ${naira(n)}` : "Send";
    };
    amount.addEventListener("input", update);
    // Quick amounts: tap one to fill the box.
    const quick = h(
        "div",
        { class: "filters", style: "margin-top:8px" },
        ["100b", "200b", "500b", "1T", "10b", "1b"].map((v) =>
            h("button", { type: "button", class: "filter", text: v.toUpperCase(), onclick: () => ((amount.value = v), update()) }),
        ),
    );
    openDialog({
        title: `Send coins to ${pane.peerName}`,
        sub: `From ${acc.username}. This can't be undone.`,
        body: [field("Amount", amount), quick, h("div", { style: "margin-top:10px" }, preview)],
        actions: [
            { label: "Cancel", onClick: (close) => close() },
            {
                label: "Send",
                kind: "primary",
                submit: true,
                onClick: async (close) => {
                    if (!parseAmount(amount.value)) throw new Error("Type a valid amount first");
                    const { label } = await api(`/accounts/${pane.id}/chat/${encodeURIComponent(pane.peer)}/coins`, { method: "POST", body: { amount: amount.value, username: pane.peerName } });
                    close();
                    pane.transferText = `Sending ${label}…`;
                    pane.renderCvHead();
                },
            },
        ],
    });
    confirmBtn = $("#modal .dialog-foot .primary");
}

// Resume AI: optionally tell it what you did by hand while it was paused.
function resumeAiDialog(pane) {
    const lead = pane.chatInfo?.lead;
    const yn = (value) => {
        const sel = h("select", {}, h("option", { value: "no", text: "No" }), h("option", { value: "yes", text: "Yes" }));
        sel.value = value ? "yes" : "no";
        return sel;
    };
    const details = yn(false);
    const completed = yn(false);
    const pkg = h("select", {}, h("option", { value: "", text: "None yet" }), ...Object.entries(S.packages).map(([b, p]) => h("option", { value: b, text: `${sizeLabel(Number(b))} (₦${p})` })));
    pkg.value = lead?.package ? String(lead.package) : "";
    openDialog({
        title: `Resume AI for ${pane.peerName}`,
        sub: "Optional: tell the AI what you already did by hand, so it carries on from there instead of repeating it.",
        body: [
            h("div", { class: "yn" }, h("span", { text: "Did you send them the account details?" }), details),
            h("div", { class: "yn" }, h("span", { text: "Which size did they pick?" }), pkg),
            h("div", { class: "yn" }, h("span", { text: "Is the order paid and fully delivered?" }), completed),
        ],
        actions: [
            { label: "Cancel", onClick: (close) => close() },
            { label: "Just resume", onClick: async (close) => (await pane.setAI(true, null), close()) },
            {
                label: "Resume with these answers",
                kind: "primary",
                onClick: async (close) => {
                    await pane.setAI(true, { details: details.value === "yes", completed: completed.value === "yes", package: pkg.value ? Number(pkg.value) : null });
                    close();
                },
            },
        ],
    });
}

// Global settings: AI, bank, WhatsApp, ignore list, which accounts "all jobs" covers, notifications.
function settingsDialog() {
    const s = S.settings;
    const ai = s.ai;

    // AI
    const model = h("input", { value: ai.model });
    const thinking = h("select", {}, ...["off", "low", "medium", "high"].map((v) => h("option", { value: v, text: v })));
    thinking.value = ai.thinking;
    const tools = Object.fromEntries(Object.keys(S.toolInfo).map((name) => [name, h("input", { type: "checkbox", checked: ai.tools[name] !== false })]));
    const system = h("textarea", { rows: 12, value: ai.systemInstruction ?? S.defaultSystem, style: "font-size:12.5px" });
    const systemState = h("div", { class: "hint" });
    const showSystemState = () => (systemState.textContent = system.value.trim() === S.defaultSystem.trim() ? "Using the default instruction." : "Using your own instruction.");
    system.addEventListener("input", showSystemState);
    showSystemState();

    // Bank
    const details = h("textarea", { rows: 2, value: s.bank.accountDetails });
    const bankUser = h("input", { type: "email", autocomplete: "off", value: s.bank.mail.user, placeholder: "the Gmail that gets Kuda alerts" });
    const bankPass = h("input", { type: "password", autocomplete: "new-password", placeholder: s.bank.mail.password ? `Saved ${s.bank.mail.password} (type to change)` : "16-letter Gmail app password" });
    const bankHost = h("input", { value: s.bank.mail.host });
    const kuda = h("input", { value: s.bank.kudaSender });

    // Other
    const whatsapp = h("input", { value: s.ownerWhatsapp });
    const ignore = h("textarea", { rows: 2, value: s.ignoreUsers.join(", "), placeholder: "friend1, friend2" });

    // Jobs: one switch per account. On = "Start all jobs" / "Stop all jobs" include it.
    const allJobsSwitches = S.accounts.map((a) => [a.id, h("input", { type: "checkbox", checked: !s.allJobsSkip.includes(a.id) })]);

    // This device
    const sound = h("input", { type: "checkbox", checked: prefs.sound });
    const browserNote = h("input", { type: "checkbox", checked: prefs.browser && "Notification" in window && Notification.permission === "granted" });
    browserNote.addEventListener("change", async () => {
        if (!browserNote.checked) return;
        if (!("Notification" in window)) {
            browserNote.checked = false;
            return toast("This browser doesn't support notifications", "err");
        }
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
            browserNote.checked = false;
            toast("Notifications are blocked for this site in the browser settings", "err");
        }
    });

    // Theme (this device): System / Light / Dark. Shown straight away; kept only if you press Save.
    let theme = prefs.theme;
    const themeSeg = h("div", { class: "seg", role: "group", "aria-label": "Theme" });
    const drawTheme = () => {
        themeSeg.replaceChildren(
            ...[["system", "System"], ["light", "Light"], ["dark", "Dark"]].map(([value, label]) =>
                h("button", { type: "button", class: theme === value ? "on" : "", text: label, onclick: () => ((theme = value), applyTheme(theme), drawTheme()) }),
            ),
        );
    };
    drawTheme();

    const testBank = h("button", { type: "button", class: "btn sm", text: "Test mailbox (save first)", onclick: (e) => busy(e.currentTarget, async () => (await api("/settings/test-bank-mail", { method: "POST" }), toast("✓ The bank mailbox login works"))) });
    const resetSystem = h("button", { type: "button", class: "btn sm", text: "Reset to default", onclick: () => ((system.value = S.defaultSystem), showSystemState()) });

    // send_account_details -> "Send account details"
    const toolTitle = (name) => name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, " ");

    // One page per tab. All pages stay in the form, so Save always saves every tab.
    const pages = {
        ai: [
            h("div", { class: "hint", style: "margin-top:12px", text: "Shared by all accounts. The AI's on/off switch and Gemini key are in each account's Settings tab." }),
            h("div", { class: "row2" }, field("Model", model), field("Thinking", thinking)),
            h("label", { text: "Tools the AI may use" }),
            ...Object.entries(tools).map(([name, input]) => switchRow(input, toolTitle(name), S.toolInfo[name])),
            h("label", { text: "System instruction" }),
            system,
            h("div", { class: "hint" }, "{{PRICE_LIST}} is replaced with: ", S.priceList),
            h("div", { class: "save-row", style: "justify-content:space-between;margin-top:8px" }, systemState, resetSystem),
        ],
        bank: [
            h("div", { class: "hint", style: "margin-top:12px", text: "Shared by all accounts." }),
            field("Account details customers pay to", details, "Sent by code when a customer picks a size. The AI never types these."),
            h("div", { class: "row2" }, field("Bank alert mailbox", bankUser), field("App password", bankPass)),
            h("div", { class: "row2" }, field("IMAP server", bankHost), field("Kuda alert sender", kuda)),
            h("div", { class: "save-row" }, testBank),
        ],
        help: [
            field("Your WhatsApp number", whatsapp, "Customers are sent here when something breaks."),
            field("People the AI never answers", ignore, "Usernames, separated by commas (friends etc.). Your own LLCU accounts are always skipped."),
        ],
        jobs: [
            h("div", { class: "hint", style: "margin-top:12px", text: "Which accounts the sidebar's \"Start all jobs\" and \"Stop all jobs\" buttons include. Switched-off accounts are left alone; you can still start or stop them from their own Jobs tab." }),
            ...(allJobsSwitches.length
                ? allJobsSwitches.map(([id, input]) => {
                      const a = S.accounts.find((x) => x.id === id);
                      return switchRow(input, a.username, a.loggedOut ? "Logged out" : a.jobsRunning ? "Jobs running now" : null);
                  })
                : [h("div", { class: "hint", text: "No accounts yet." })]),
        ],
        device: [
            h("div", { class: "hint", style: "margin-top:12px", text: "Saved in this browser only, so each phone or PC can be different." }),
            h("label", { text: "Theme" }),
            themeSeg,
            h("label", { text: "Notifications" }),
            switchRow(sound, "Sound", "A short beep when a message arrives."),
            switchRow(browserNote, "Browser notifications", "Pop-ups when this tab is in the background."),
        ],
    };
    const tabList = [["ai", "AI", "bot"], ["bank", "Bank", "bank"], ["help", "People", "users"], ["jobs", "Jobs", "play"], ["device", "Device", "bell"]];
    const pageEls = Object.fromEntries(Object.entries(pages).map(([id, nodes]) => [id, h("div", { class: "dpage" }, nodes)]));
    const nav = h("div", { class: "dtabs", role: "tablist" });
    const showPage = (id) => {
        for (const [pid, el] of Object.entries(pageEls)) el.hidden = pid !== id;
        nav.replaceChildren(...tabList.map(([tid, label, ic]) => h("button", { type: "button", role: "tab", class: `dtab ${tid === id ? "on" : ""}`, onclick: () => showPage(tid) }, icon(ic, 16), label)));
        nav.nextElementSibling?.scrollTo?.(0, 0); // the dialog body: back to the top of the new page
    };
    showPage("ai");

    openDialog({
        title: "Settings",
        wide: true,
        nav,
        body: Object.values(pageEls),
        onClose: () => applyTheme(prefs.theme), // the saved theme (the new one after Save, the old one otherwise)
        actions: [
            { label: "Cancel", onClick: (close) => close() },
            {
                label: "Save",
                kind: "primary",
                onClick: async (close) => {
                    const systemText = system.value.trim() === S.defaultSystem.trim() ? "" : system.value;
                    const body = {
                        ai: {
                            model: model.value,
                            thinking: thinking.value,
                            tools: Object.fromEntries(Object.entries(tools).map(([n, input]) => [n, input.checked])),
                            systemInstruction: systemText,
                        },
                        bank: { accountDetails: details.value, mail: { user: bankUser.value, password: bankPass.value, host: bankHost.value }, kudaSender: kuda.value },
                        ownerWhatsapp: whatsapp.value,
                        ignoreUsers: ignore.value,
                        allJobsSkip: allJobsSwitches.filter(([, input]) => !input.checked).map(([id]) => id),
                    };
                    await api("/settings", { method: "POST", body });
                    prefs.sound = sound.checked;
                    prefs.browser = browserNote.checked;
                    prefs.theme = theme;
                    savePrefs();
                    close();
                    await refreshState();
                    toast("Settings saved");
                },
            },
        ],
    });
}

// =====================================================================================
// 7. live updates + notifications
// =====================================================================================

let events = null;

function connectEvents() {
    events?.close();
    events = new EventSource("/api/events");
    let dropped = false;

    events.addEventListener("open", () => {
        setLive(true);
        // Back after a drop (server restart, network): catch up on what was missed.
        if (dropped) {
            dropped = false;
            refreshState()
                .then(() => Promise.all(S.accounts.map((a) => loadThreads(a.id))))
                .catch(() => {});
        }
    });
    events.addEventListener("error", async () => {
        dropped = true;
        setLive(false);
        if (events.readyState === EventSource.CLOSED) {
            // The server refused the stream (logged out?) or is down: check, then try again.
            const me = await fetch("/api/me").then((r) => r.json()).catch(() => ({ loggedIn: true }));
            if (!me.loggedIn) return showLogin();
            setTimeout(connectEvents, 5_000);
        }
    });

    const on = (type, fn) => events.addEventListener(type, (e) => fn(JSON.parse(e.data)));

    on("threads", ({ account, threads }) => {
        S.threads[account] = threads;
        panes.get(account)?.onThreads();
        renderSidebar();
    });
    on("lead", ({ account, peer, lead }) => {
        const t = (S.threads[account] ?? []).find((x) => x.id === peer);
        if (t) t.lead = lead;
        const pane = panes.get(account);
        pane?.onLead(peer, lead);
        pane?.renderThreads();
    });
    on("account", () => refreshState().catch(() => {}));
    on("transfer", (event) => {
        panes.get(event.account)?.onTransfer(event);
        if (event.done) toast(event.text, event.error ? "err" : "");
    });
    on("notify", notify);
    on("typing", ({ account, peer, on }) => setTyping(account, peer, on));
    // A new message, pushed live: the chat list and the open chat update without waiting for a reload.
    on("message", ({ account, peer, message }) => {
        const pane = panes.get(account);
        if (!message.mine) setTyping(account, peer, false); // they sent it, so they stopped typing
        const list = S.threads[account];
        const t = list?.find((x) => x.id === peer);
        if (t && message.at > t.at) {
            t.at = message.at;
            t.last = { body: message.body, mine: message.mine };
            if (!message.mine && pane?.peer !== peer) t.unread = (t.unread || 0) + 1;
            list.sort((a, b) => b.at - a.at);
            pane?.renderThreads();
            renderSidebar();
        }
        pane?.onLiveMessage(peer, message);
    });
    on("chat", ({ account, peer }) => panes.get(account)?.onChatChanged(peer));
}

// ---- "typing…" ----
// Who is typing to which account: "account:peer" -> timer. While someone types, the game repeats
// "typing" every 4s, so 8s with no news means they stopped (or the stop signal got lost).
const typingNow = new Map();
const isTypingTo = (account, peer) => typingNow.has(`${account}:${peer}`);
function setTyping(account, peer, on) {
    const key = `${account}:${peer}`;
    const was = typingNow.has(key);
    clearTimeout(typingNow.get(key));
    if (on) typingNow.set(key, setTimeout(() => setTyping(account, peer, false), 8_000));
    else typingNow.delete(key);
    if (was === on) return; // nothing to redraw
    const pane = panes.get(account);
    pane?.renderThreads();
    if (pane?.peer === peer) pane.renderCvHead();
}

// The dot at the bottom of the sidebar: green while live updates flow, amber while reconnecting.
function setLive(on) {
    const el = $("#liveStatus");
    el.classList.toggle("off", !on);
    el.textContent = on ? "Live" : "Reconnecting…";
}

// A new message (or a chat that needs you, or a logged-out account).
function notify(n) {
    const pane = panes.get(n.account);
    const looking = !document.hidden && document.hasFocus() && pane?.el.isConnected && pane.tab === "chats" && pane.peer === n.peer;
    if (looking && n.kind !== "logout") return;
    const logout = n.kind === "logout";
    const muted = isMuted(n.account);
    if (muted && !logout) return; // muted on this device (a logged-out warning still shows, silently)

    const title = logout ? n.accountName : `${n.username ?? ""} → ${n.accountName}`;
    if (prefs.sound && !muted) beep(S.accounts.findIndex((a) => a.id === n.account));
    if (!muted) ring(n.account);
    // The pop-up says which account it came to: "tunde_x  on kojicash".
    const heading = logout ? h("b", { text: title }) : h("b", {}, n.username ?? "", h("span", { class: "via", text: `on ${n.accountName}` }));
    const el = h("div", { class: `toast ${logout ? "err" : "msg"}` }, logout ? icon("alert", 16) : avatar(n.username, "sm"), h("div", { class: "t" }, heading, n.body));
    el.addEventListener("click", () => {
        if (n.peer) goTo(n.account, n.peer, n.username);
        dismiss(el);
    });
    $("#toasts").append(el);
    setTimeout(() => dismiss(el), 7000);

    if (!muted && prefs.browser && "Notification" in window && Notification.permission === "granted" && (document.hidden || !document.hasFocus())) {
        const note = new Notification(title, { body: n.body, tag: `${n.account}:${n.peer ?? ""}` });
        note.onclick = () => {
            window.focus();
            if (n.peer) goTo(n.account, n.peer, n.username);
            note.close();
        };
    }
}

// Shows that account's chat with that person.
function goTo(accountId, peer, username) {
    if (!visibleIds().includes(accountId)) selectAccount(accountId);
    panes.get(accountId)?.openChat(peer, username);
}

// A short two-note beep made with the Web Audio API (no sound file needed).
// Each account rings a little higher than the one above it in the sidebar (the 1st keeps the original
// sound), so you can also hear which one it is. Goes round again after 4 accounts.
let audio = null;
function unlockSound() {
    try {
        audio ??= new AudioContext();
        audio.resume();
    } catch {
        audio = null;
    }
}
function beep(accountIndex = 0) {
    if (!audio || audio.state !== "running") return;
    const now = audio.currentTime;
    const pitch = 2 ** ((Math.max(0, accountIndex) % 4) * 3 / 12); // 3 semitones higher per account
    for (const [i, freq] of [880, 1320].entries()) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.frequency.value = freq * pitch;
        gain.gain.setValueAtTime(0.0001, now + i * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.15, now + i * 0.12 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.11);
        osc.connect(gain).connect(audio.destination);
        osc.start(now + i * 0.12);
        osc.stop(now + i * 0.12 + 0.12);
    }
}

// ---- go ----
(async () => {
    try {
        const me = await (await fetch("/api/me")).json();
        if (me.loggedIn) await start();
        else showLogin();
    } catch {
        showLogin();
    }
})();
