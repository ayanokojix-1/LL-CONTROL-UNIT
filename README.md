# LLCU: Lagos Life Control Unit

Several Lagos Life accounts in one browser tab, without running the game. For every account:

- **Chats**: a full chat client (inbox, messages, search players, start new chats).
- **AI** (optional, Gemini): answers customers, sends your account details, checks the Kuda alert, pays out. **Customers always pay first** (no 10B starter any more).
- **Jobs**: LL-AUTO-SELL's job poster and first messages, unchanged.
- **Send coins**: a button in any chat (split into 100B transfers, two-step codes handled).
- **Notifications** for new messages on any account, plus **split view** on big screens.

## Run it on your PC

```bash
npm install
cp .env.example .env     # then fill in ADMIN_PASSWORD and DATABASE_URL
npm run dev              # http://localhost:3200
```

## Deploy (Render / Railway)

1. Create a PostgreSQL database: **Render → New → PostgreSQL**, or **Railway → New → Database → PostgreSQL**. Copy its connection string. Use the *internal* URL when the app runs on the same platform. LLCU creates its tables by itself on first start.
2. Create a Web Service from this folder: build `npm install`, start `npm start`.
3. Set the environment variables:

| Variable | |
|---|---|
| `ADMIN_PASSWORD` | Password for the website (8+ characters, make it strong: the site is on the internet) |
| `DATABASE_URL` | PostgreSQL connection string |
| `DATABASE_SSL` | `true` if you use the database's *external* URL (over the internet); leave empty for the internal one |
| `LL_DEV` | Optional, the `ll_dev` cookie sent at login (same default as LL-AUTO-SELL) |

Render and Railway give you HTTPS automatically, and the app sets secure cookies behind it.

> **Keep it awake.** Render's free plan puts the app to sleep after 15 minutes without visitors. A sleeping app doesn't post jobs, reply or pay out. Use a paid instance (Render Starter or Railway), which stays on.

Everything else is typed into the website, not `.env`: Lagos Life logins, transfer PINs, Lagos Life mailboxes (for two-step codes), the Gemini key, bank details and the bank mailbox.

## First-time setup in the website

1. **Add account**: the Lagos Life username and password. The password is only used to log in and is never saved.
2. Account **Settings** tab: the account's own **Gemini API key** and its **AI on/off switch** (an account's AI runs only when it has a key and the switch is on; each key has its own limits, so busy accounts don't slow each other down), the **transfer PIN**, and the account's **Lagos Life mailbox** (Gmail address and app password), so two-step codes for big transfers can be read.
3. **⚙ Settings** (sidebar):
   - **AI**: options shared by every account: the model, thinking level, tools and system instruction (*Reset to default* brings back the built-in one). There is no global on/off switch or key: those are per account.
   - **Bank**: the account details customers pay to, and the Gmail that receives Kuda alerts (with an app password). These are shared by all accounts.
   - **Notifications**: sound and browser pop-ups, set per device.

## How the AI behaves

- When it's on, it replies to every chat **by default**. Use **⏸ Pause AI** in a chat to take over, then **▶ Resume AI** to hand it back. Resume can tell it what you did meanwhile.
- When the AI is switched on, it only takes conversations that start **after** that moment. It doesn't suddenly answer everyone from before.
- Order flow: price list → they name a size → account details (sent by code) → they pay and give their full name → Kuda alert checked → coins sent in 100B parts.
- Pay-first policy: if someone asks you to send first or half first, the AI stays kind but firm, and suggests starting with the smallest package (10b for ₦100).
- Prices live in `lib/config.js` (`PACKAGES`). The prompt fills them in through `{{PRICE_LIST}}`.
- Anything it can't handle goes to **Needs you** (a badge in the sidebar, plus a notification), and the customer is pointed to your WhatsApp.

## Split view (PC / tablet)

On an account's **⋮** menu, choose **Split left / right** or **Split up / down**. Each account gets its own pane. Three fit side by side (or stacked); more wrap into extra columns or rows. **Exit split view** is in the sidebar. Phones always show one account.

## Importing your old records

So past customers, used payment alerts and already-pitched applicants carry over:

1. Add the account in the website first.
2. Run:

```bash
npm run import-ll-auto -- --account kojicash --llauto ../LL-AUTO/bot/data/kojicash --sell ../LL-AUTO-SELL/data/kojicash
npm run import-ll-auto -- --account the_ayanokoji --llauto ../LL-AUTO/bot/data/the_ayanokoji
```

3. Restart LLCU.

Messages from before the import are not answered by the AI.

## Files

| | |
|---|---|
| `server.js` | website login, API, live updates |
| `lib/config.js` | **prices, timings, defaults**: the file to tweak |
| `lib/accounts.js`, `lib/account.js` | the accounts and what each one runs |
| `lib/chat.js` | inbox watcher (notifications) + the AI loop |
| `lib/ai/prompt.js` | the default system instruction (pay-first policy) |
| `lib/ai/tools.js`, `lib/ai/turn.js` | what the AI may do, and the checks on what it writes |
| `lib/payments.js` | account details, payment check, payout |
| `lib/jobs.js` | job posting + first messages (from LL-AUTO-SELL) |
| `lib/messaging.js` | sending messages like a person (typing…, blocks, refusals) |
| `lib/lagos/` | Lagos Life client: login, chat, jobs, live connection, money, two-step |
| `lib/mail.js` | reads Kuda alerts and two-step codes (IMAP, read-only) |
| `lib/db.js`, `lib/leads.js`, `lib/settings.js` | PostgreSQL storage (each record is a JSON document in a JSONB column) |
| `public/` | the website (plain HTML/CSS/JS, no build step) |
| `scripts/check.js` | `npm run check`: self-test of prices, parsers and the prompt |
