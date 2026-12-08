// Small helpers used everywhere.

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const log = (...args) => console.log(new Date().toISOString(), ...args);

// Reads (GET) are safe to repeat: a hiccup gets 2 more tries a couple of seconds apart.
export async function withRetry(fn, tries = 3) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await fn();
        } catch (err) {
            if (attempt >= tries || err.code === "AUTH") throw err;
            await delay(2_000 * attempt);
        }
    }
}

// An error with a `code` the rest of the app can check (err.code === "BLOCKED", ...).
export const codedError = (message, code, extra = {}) => Object.assign(new Error(message), { code, ...extra });

// Secrets (PINs, app passwords, API keys) never go back to the browser. The page only sees whether
// one is set. `showTail`: also the last 3 characters (only for API keys, so you can tell which one is saved).
export const mask = (secret, showTail = false) => {
    if (!secret) return "";
    return showTail ? `••••${String(secret).slice(-3)}` : "••••••";
};

// A random wait between min and max milliseconds.
export const randomBetween = (min, max) => min + Math.random() * (max - min);
