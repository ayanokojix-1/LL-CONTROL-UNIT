import { DEFAULT_JOBS } from "./config.js";
import { broadcast } from "./events.js";
import { markBlocked, sendSequence } from "./messaging.js";
import { isIgnored } from "./settings.js";
import { delay } from "./util.js";

// One account's job posting + first messages (LL-AUTO-SELL's automation, unchanged in spirit).
//
// Every cycle (default once a minute):
//   1. Load your jobs. Everyone who applied to an open job and hasn't been messaged gets the first
//      messages, in order, one person at a time. They become a chat the AI can take over.
//   2. Recurring mode: if no job is open, or nobody new applied for `repostAfterMin`, cancel the
//      jobs this app posted and post `jobCount` fresh ones.
// Progress is saved after every single message, so a restart never messages anyone twice.

const LIMITS = {
    title: 120,
    message: 500,
    messages: 6,
    jobCount: [1, 5],
    repostAfterMin: [1, 240],
    stepDelaySec: [1, 60],
    applicantDelaySec: [1, 120],
    pollSec: [20, 600],
};

const clamp = (n, [lo, hi], name) => {
    const v = Number(n);
    if (!Number.isFinite(v) || v < lo || v > hi) throw new Error(`${name} must be between ${lo} and ${hi}`);
    return Math.round(v);
};

// Throws a readable error for anything the page shouldn't be able to save.
export function validateJobSettings(input) {
    const job = input.job ?? {};
    const title = String(job.title ?? "").trim();
    if (!title) throw new Error("The job needs a title");
    if (title.length > LIMITS.title) throw new Error(`Job title is longer than ${LIMITS.title} characters`);
    const fee = Number(job.fee);
    if (!Number.isSafeInteger(fee) || fee <= 0) throw new Error("Job fee must be a whole number above 0");
    const hours = Number(job.hours ?? 0);
    if (!Number.isInteger(hours) || hours < 0 || hours > 72) throw new Error("Job hours must be 0–72");

    const messages = (input.messages ?? []).map((m) => String(m).trim()).filter(Boolean);
    if (!messages.length) throw new Error("Add at least one message to send");
    if (messages.length > LIMITS.messages) throw new Error(`At most ${LIMITS.messages} messages`);
    if (messages.some((m) => m.length > LIMITS.message)) throw new Error(`Each message must be under ${LIMITS.message} characters`);

    return {
        job: { title, fee, hours },
        recurring: Boolean(input.recurring),
        jobCount: clamp(input.jobCount, LIMITS.jobCount, "Jobs kept open"),
        repostAfterMin: clamp(input.repostAfterMin, LIMITS.repostAfterMin, "Repost after (minutes)"),
        messages,
        stepDelaySec: clamp(input.stepDelaySec, LIMITS.stepDelaySec, "Gap between messages"),
        applicantDelaySec: clamp(input.applicantDelaySec, LIMITS.applicantDelaySec, "Gap between people"),
        pollSec: clamp(input.pollSec, LIMITS.pollSec, "Check every (seconds)"),
    };
}

// {name} in a message becomes the applicant's username.
const fill = (template, applicant) => template.replaceAll("{name}", applicant.username ?? "");

export class Jobs {
    constructor(acc) {
        this.acc = acc;
        acc.doc.jobs = { ...structuredClone(DEFAULT_JOBS), ...acc.doc.jobs };
        acc.doc.jobState ??= { ids: [], lastActivity: Date.now() };
        this.running = false;
        this.stopping = false;
        this.wake = null;
        this.lastCycleAt = null;
        this.nextCycleAt = null;
        this.openJobs = [];
        this.error = null;
        this.busy = Promise.resolve(); // posting/cancelling never overlaps
    }

    get settings() {
        return this.acc.doc.jobs;
    }
    get state() {
        return this.acc.doc.jobState;
    }
    log(msg) {
        this.acc.log(`[jobs] ${msg}`);
    }

    saveSettings(input) {
        Object.assign(this.settings, validateJobSettings(input));
        this.acc.save();
        this.log("Settings saved");
        return this.settings;
    }

    // Sleeps, but wakes up at once when stopped.
    async nap(ms) {
        await Promise.race([delay(ms), new Promise((r) => (this.wake = r))]);
        this.wake = null;
    }

    exclusive(fn) {
        const run = this.busy.then(fn, fn);
        this.busy = run.catch(() => {});
        return run;
    }

    // ---- start / stop ----

    start() {
        // Pressed while still "Stopping…": the loop hasn't ended yet, so it just carries on.
        if (this.running && this.stopping) {
            this.stopping = false;
            this.settings.running = true;
            this.acc.save();
            this.log("Started again");
            broadcast("account", { account: this.acc.id });
            return;
        }
        if (this.running) return;
        this.settings.running = true;
        this.acc.save();
        this.running = true;
        this.stopping = false;
        this.error = null;
        this.log("Started");
        this.loop();
        broadcast("account", { account: this.acc.id }); // the sidebar's Start all / Stop all buttons
    }

    stop() {
        this.settings.running = false;
        this.acc.save();
        if (!this.running) return;
        this.stopping = true;
        this.wake?.();
        this.log("Stopping…");
        broadcast("account", { account: this.acc.id });
    }

    // Stops the loop without changing the saved "running" flag (server shutdown, account removed),
    // so jobs that were running start again with the server.
    halt() {
        if (!this.running) return;
        this.stopping = true;
        this.wake?.();
    }

    async loop() {
        while (!this.stopping) {
            try {
                if (this.acc.doc.loggedOut) throw Object.assign(new Error("account is logged out"), { code: "AUTH" });
                await this.cycle();
                this.error = null;
            } catch (err) {
                this.error = err.message;
                this.log(`Cycle failed: ${err.message}`);
                if (err.code === "AUTH") {
                    this.acc.handleError(err, "jobs");
                    this.settings.running = false; // log in again, then press Start
                    this.acc.save();
                    break;
                }
            }
            if (this.stopping) break;
            this.nextCycleAt = Date.now() + this.settings.pollSec * 1000;
            await this.nap(this.settings.pollSec * 1000);
        }
        this.running = false;
        this.stopping = false;
        this.nextCycleAt = null;
        this.log("Stopped");
        broadcast("account", { account: this.acc.id });
    }

    // ---- one cycle ----

    async loadOpenJobs() {
        const data = await this.acc.client.jobs();
        const open = (data.mine ?? []).filter((job) => job.status === "open");
        this.openJobs = open.map((job) => ({
            id: job.id,
            title: job.title ?? "",
            fee: job.fee ?? null,
            applicants: (job.applicants ?? []).map((a) => ({ id: a.id, username: a.username })),
            ours: this.state.ids.includes(job.id),
        }));
        return open;
    }

    // Applicants not messaged yet. Someone who is already a chat (they DMed us, or applied before)
    // is not pitched again; the AI already talks to them.
    newApplicants(openJobs) {
        const pending = new Map(); // the same person can apply to several jobs: message them once
        for (const job of openJobs) {
            for (const a of job.applicants ?? []) {
                if (isIgnored(a.username) || this.acc.isOwnAccount(a.id)) continue;
                const lead = this.acc.leads.get(a.id);
                if (!lead || lead.stage === "pitching") pending.set(a.id, a);
            }
        }
        return [...pending.values()];
    }

    async cycle() {
        this.lastCycleAt = Date.now();
        const openJobs = await this.loadOpenJobs();
        const pending = this.newApplicants(openJobs);
        if (pending.some((a) => !this.acc.leads.get(a.id))) {
            this.state.lastActivity = Date.now();
            this.acc.save();
        }
        this.log(`${openJobs.length} open job(s), ${pending.length} new applicant(s)`);

        for (const applicant of pending) {
            if (this.stopping) return;
            try {
                await this.pitch(applicant);
            } catch (err) {
                if (err.code === "AUTH") throw err;
                if (err.code === "BLOCKED") markBlocked(this.acc, this.acc.leads.get(applicant.id));
                else this.log(`couldn't message ${applicant.username}: ${err.message} (retrying next cycle)`);
            }
            await this.nap(this.settings.applicantDelaySec * 1000);
        }

        if (this.settings.recurring && !this.stopping) {
            const stale = Date.now() - this.state.lastActivity >= this.settings.repostAfterMin * 60_000;
            if (openJobs.length === 0 || stale) {
                try {
                    await this.repost(openJobs.length === 0 ? "no job open" : `no new applicants for ${this.settings.repostAfterMin} min`);
                } catch (err) {
                    if (err.code === "AUTH") throw err;
                    this.log(`Repost failed: ${err.message} (retrying next cycle)`);
                }
            }
        }
    }

    // Resumes where a previous attempt stopped: lead.sent.pitch counts messages already delivered.
    async pitch(applicant) {
        const leads = this.acc.leads;
        const lead = leads.get(applicant.id) ?? leads.create(applicant.id, applicant.username, "pitching", { source: "job", pitchStartedAt: Date.now() });
        if (!lead.sent.pitch) this.log(`Messaging ${applicant.username}`);
        const messages = this.settings.messages.map((m) => fill(m, applicant));
        await sendSequence(this.acc, lead, "pitch", messages, this.settings.stepDelaySec * 1000);
        // Anything they wrote since the pitch started is for the AI to answer.
        lead.lastAt = lead.pitchStartedAt ?? Date.now();
        await leads.setStage(lead, "chatting");
        this.log(`✓ ${applicant.username}`);
    }

    // ---- jobs ----

    // Cancels the jobs this app posted, then posts `jobCount` new ones.
    repost(reason) {
        return this.exclusive(async () => {
            this.log(`Reposting (${reason})`);
            while (this.state.ids.length) {
                const id = this.state.ids[0];
                try {
                    await this.acc.client.cancelJob(id);
                    this.log(`cancelled job ${id}`);
                } catch (err) {
                    if (err.code === "AUTH") throw err;
                    this.log(`job ${id} could not be cancelled (${err.message}); forgetting it`);
                }
                this.state.ids.shift();
                this.acc.save();
            }
            while (this.state.ids.length < this.settings.jobCount) await this.postOne();
            this.state.lastActivity = Date.now();
            this.acc.save();
            await this.loadOpenJobs().catch(() => {});
        });
    }

    async postOne() {
        const { id } = await this.acc.client.postJob(this.settings.job);
        this.state.ids.push(id);
        await this.acc.save();
        this.log(`posted job ${id}: "${this.settings.job.title}"`);
        return id;
    }

    // "Post now": one extra job with the current settings.
    postNow() {
        return this.exclusive(async () => {
            const id = await this.postOne();
            this.state.lastActivity = Date.now();
            this.acc.save();
            await this.loadOpenJobs().catch(() => {});
            return id;
        });
    }

    cancel(id) {
        return this.exclusive(async () => {
            await this.acc.client.cancelJob(id);
            this.state.ids = this.state.ids.filter((x) => x !== id);
            this.acc.save();
            this.log(`Cancelled job ${id}`);
            await this.loadOpenJobs().catch(() => {});
        });
    }

    async refresh() {
        await this.loadOpenJobs();
        return this.openJobs;
    }

    // ---- for the page ----

    status() {
        const pitched = this.acc.leads.all().filter((l) => l.source === "job" && l.stage !== "pitching");
        const dayAgo = Date.now() - 86_400_000;
        return {
            running: this.running,
            stopping: this.stopping,
            error: this.error,
            lastCycleAt: this.lastCycleAt,
            nextCycleAt: this.nextCycleAt,
            lastActivity: this.state.lastActivity,
            openJobs: this.openJobs,
            stats: {
                messaged: pitched.length,
                today: pitched.filter((l) => (l.pitchStartedAt ?? l.createdAt) >= dayAgo).length,
                openJobs: this.openJobs.length,
            },
            settings: { ...this.settings },
        };
    }
}
