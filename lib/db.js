import pg from "pg";
import { DATABASE_SSL, DATABASE_URL } from "./config.js";
import { log } from "./util.js";

// PostgreSQL, so nothing is lost when Render / Railway redeploys the app.
//
// Each record is a JSON document (the same objects the app works with), stored in a JSONB column
// "data" next to its id. Tables:
//   settings  one row, id "global"         (AI, bank, WhatsApp, ignore list)
//   accounts  one per Lagos Life account, id = its Lagos Life user id
//   leads     one per (account, person) conversation, id = "<accountId>:<personId>"
//   payments  every Kuda alert already used to pay for an order, id = the email's id
//             (shared by ALL accounts: the primary key makes it impossible to use one twice)
//   sessions  website logins (deleted when they expire)
// The tables are created automatically on start.

let pool = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (id TEXT PRIMARY KEY, data JSONB NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, data JSONB NOT NULL);
CREATE TABLE IF NOT EXISTS leads    (id TEXT PRIMARY KEY, account TEXT NOT NULL, data JSONB NOT NULL);
CREATE INDEX IF NOT EXISTS leads_account ON leads (account);
CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, account TEXT, peer TEXT, data JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires TIMESTAMPTZ NOT NULL);
`;

export async function connectDb() {
    if (!DATABASE_URL) throw new Error("DATABASE_URL is not set. Put your PostgreSQL connection string in it.");
    pool = new pg.Pool({
        connectionString: DATABASE_URL,
        // Hosted databases reached over the internet usually need SSL (DATABASE_SSL=true).
        ssl: DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
        max: 5,
    });
    pool.on("error", (err) => log(`database connection problem: ${err.message}`)); // an idle connection dropped
    await pool.query(SCHEMA);
    log("connected to PostgreSQL");
    return pool;
}

// Runs one SQL statement. Always use $1, $2… for values (never paste values into the SQL text).
export function query(sql, params = []) {
    if (!pool) throw new Error("database not connected yet");
    return pool.query(sql, params);
}

// JSONB can't hold the "null" character (\u0000), which a customer's message could contain: drop it.
const toJson = (doc) => JSON.stringify(doc, (key, value) => (typeof value === "string" ? value.replaceAll("\u0000", "") : value));

// All documents of a table: SELECT data FROM <table> [WHERE …]
export async function loadAll(table, where = "", params = []) {
    const { rows } = await query(`SELECT data FROM ${table} ${where}`, params);
    return rows.map((r) => r.data);
}

// save(doc) writes the whole document (insert, or replace if the id exists).
// `extra(doc)` gives values for extra columns (leads keep their account id in its own column).
//
// Saves of the same document run one after another, never at the same time, so an older copy can
// never land after a newer one. If several saves are requested while one is still waiting to start,
// they share that one write (it reads the document at the moment it starts, so it has every change).
//
// The returned promise resolves once the document as it was at this call is safely stored.
// `await` it before anything that must survive a crash (for example right before sending money).
export function makeSaver(table, extra = null) {
    const queues = new Map(); // id -> { tail, waiting }
    const extraCols = extra ? Object.keys(extra({})) : [];
    const cols = ["id", "data", ...extraCols];
    const sql =
        `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")}) ` +
        `ON CONFLICT (id) DO UPDATE SET ${cols.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ")}`;

    return function save(doc) {
        const id = doc._id;
        let q = queues.get(id);
        if (!q) queues.set(id, (q = { tail: Promise.resolve(), waiting: null }));
        if (q.waiting) return q.waiting; // a write that hasn't started yet will include this change

        const write = q.tail.then(() => {
            q.waiting = null; // from now on, new changes need a new write
            const values = [id, toJson(doc), ...(extra ? Object.values(extra(doc)) : [])];
            return query(sql, values);
        });
        q.waiting = write;
        q.tail = write.catch((err) => log(`saving ${table}/${id} failed: ${err.message}`));
        write.catch(() => {}); // callers that don't await it must not crash the app
        return write;
    };
}
