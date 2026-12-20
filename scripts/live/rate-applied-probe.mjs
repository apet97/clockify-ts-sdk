#!/usr/bin/env node
// Measures whether Clockify applies a write it answers with 429 (rate.apiKey.applied).
//
// Each round sends one concurrent burst of uniquely marked writes above the documented per-second limit:
// time-entry creates and tag creates, alternating. Every answer is recorded. After the last round the probe
// waits, lists every marked entry and tag twice (15 s and 75 s after the last write) and compares the lists
// with the answers. Then it deletes every marked record and lists again to confirm nothing is left.
// It stops sending bursts on any answer other than 2xx or 429.
//
// Usage: CLOCKIFY_DEV_API_KEY=… node scripts/live/rate-applied-probe.mjs --workspace <id> --out <file> [--rounds 4] [--burst 160]
// The key is read from the environment only and never written.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { redactor } from "./invoice-units-probe.mjs";

const BASE = "https://developer.clockify.me/api/v1";
const ALLOWED = new Set(["69bda6b317a0c5babe34b4ff", "6b1dfdbdb943e372855a918b"]);
const DAY = "2023-10-13";
const RETRY_HEADERS = ["retry-after", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Which marked writes exist after the burst, by the status their create was answered with. */
export function tally(writes, present) {
    const out = {};
    for (const w of writes) {
        const key = `${w.kind}.${w.status}`;
        out[key] ??= { answered: 0, present: 0, copies: 0 };
        out[key].answered++;
        const n = present.get(w.marker) ?? 0;
        if (n > 0) out[key].present++;
        out[key].copies += n;
    }
    return out;
}

async function main() {
    const { values } = parseArgs({ options: { workspace: { type: "string" }, out: { type: "string" },
        rounds: { type: "string", default: "4" }, burst: { type: "string", default: "160" } } });
    const key = process.env.CLOCKIFY_DEV_API_KEY;
    if (!key || !values.workspace || !values.out) throw new Error("usage: CLOCKIFY_DEV_API_KEY=… --workspace <id> --out <file>");
    const ws = values.workspace;
    if (!ALLOWED.has(ws)) throw new Error("Not a test workspace");
    const redact = redactor(ws);
    redact(ws);
    const headers = { "X-Api-Key": key, "Content-Type": "application/json" };
    const info = await fetch(`${BASE}/workspaces/${ws}`, { headers }).then((r) => r.json());
    if (info?.id !== ws) throw new Error("The key does not open the named workspace");
    const me = await fetch(`${BASE}/user`, { headers }).then((r) => r.json());
    const plan = String(info.featureSubscriptionType).split("_")[0];
    const run = "zz-r429-" + Date.now().toString(36);
    const writes = [];
    const rows = [];
    // The workspace requires a project on entries: one marked project holds them.
    const made = await fetch(`${BASE}/workspaces/${ws}/projects`, { method: "POST", headers,
        body: JSON.stringify({ name: run, isPublic: false }) });
    if (made.status !== 201) throw new Error("project create answered " + made.status);
    const projectId = (await made.json()).id;
    let stopped = null;

    async function send(kind, marker, round, i) {
        const entry = kind === "entry";
        const minute = (round * 400 + i) % 1440;
        const start = new Date(Date.parse(`${DAY}T00:00:00Z`) + minute * 60_000);
        const body = entry ? { start: start.toISOString(), end: new Date(start.getTime() + 60_000).toISOString(), description: marker, projectId }
            : { name: marker };
        const path = entry ? "/time-entries" : "/tags";
        const t0 = Date.now();
        let status = 0, data = null, retry = {};
        try {
            const response = await fetch(`${BASE}/workspaces/${ws}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
            status = response.status;
            retry = Object.fromEntries(RETRY_HEADERS.filter((h) => response.headers.has(h)).map((h) => [h, response.headers.get(h)]));
            const text = await response.text();
            try { data = text ? JSON.parse(text) : null; } catch { data = text.slice(0, 120); }
        } catch (error) {
            data = String(error?.cause?.code ?? error?.name ?? "error");
        }
        const w = { kind, marker, round, status, ms: Date.now() - t0, id: status < 300 ? data?.id ?? null : null };
        writes.push(w);
        rows.push(redact({ case: `burst.${round}.${kind}`, operationId: entry ? "postWorkspacesWorkspaceIdTimeEntries" : "postWorkspacesWorkspaceIdTags",
            method: "POST", path: "/workspaces/{workspaceId}" + path, status,
            request: { path: `/workspaces/${ws}${path}`, body }, response: status < 300 ? { id: data?.id ?? null } :
                data && typeof data === "object" ? { code: data.code ?? null, message: data.message ?? null } : { text: data },
            ...(Object.keys(retry).length && { headers: retry }), ms: w.ms }));
        return w;
    }

    // Paced reads and deletes for the list and cleanup phases. A 429 here waits and resends:
    // reads are safe, and a delete of a record already gone answers 400/404.
    async function paced(method, url, body) {
        for (let attempt = 0; attempt < 8; attempt++) {
            await sleep(120);
            const response = await fetch(url, { method, headers, ...(body && { body: JSON.stringify(body) }) });
            if (response.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            return { status: response.status, data };
        }
        return { status: 429, data: null };
    }

    async function listMarked() {
        const entries = [], tags = [];
        for (let page = 1; page < 50; page++) {
            const { status, data } = await paced("GET", `${BASE}/workspaces/${ws}/user/${me.id}/time-entries?start=${DAY}T00:00:00Z&end=${DAY}T23:59:59Z&page-size=200&page=${page}`);
            if (status !== 200) throw new Error("entry list answered " + status);
            entries.push(...data.filter((e) => String(e.description ?? "").startsWith(run)));
            if (data.length < 200) break;
        }
        for (let page = 1; page < 50; page++) {
            const { status, data } = await paced("GET", `${BASE}/workspaces/${ws}/tags?name=${run}&page-size=200&page=${page}`);
            if (status !== 200) throw new Error("tag list answered " + status);
            tags.push(...data.filter((t) => String(t.name ?? "").startsWith(run)));
            if (data.length < 200) break;
        }
        return { entries: entries.map((e) => ({ id: e.id, marker: e.description })), tags: tags.map((t) => ({ id: t.id, marker: t.name })) };
    }

    const lists = [];
    const rounds = Number(values.rounds), burst = Number(values.burst);
    let lastWrite = Date.now();
    try {
        for (let round = 0; round < rounds && !stopped; round++) {
            // Warm connections with a few reads so the burst is not spread by TLS set-up.
            await Promise.all(Array.from({ length: 4 }, () => fetch(`${BASE}/workspaces/${ws}/tags?page-size=1`, { headers }).then((r) => r.text())));
            await sleep(1500);
            const answers = await Promise.all(Array.from({ length: burst }, (_, i) =>
                send(i % 2 ? "tag" : "entry", `${run}-r${round}-${i % 2 ? "t" : "e"}${i}`, round, i)));
            lastWrite = Date.now();
            const odd = answers.filter((a) => !(a.status >= 200 && a.status < 300) && a.status !== 429);
            if (odd.length) stopped = { round, statuses: [...new Set(odd.map((a) => a.status))] };
            const counts = {};
            for (const a of answers) counts[a.status] = (counts[a.status] ?? 0) + 1;
            console.log(`round ${round}: ${JSON.stringify(counts)}`);
            await sleep(4000);
        }
        for (const wait of [15_000, 75_000]) {
            await sleep(Math.max(0, lastWrite + wait - Date.now()));
            const list = await listMarked();
            lists.push({ afterMs: Date.now() - lastWrite, entries: list.entries.length, tags: list.tags.length, list });
        }
    } finally {
        // Clean up everything marked, whatever the answers said.
        let remaining = null;
        for (let pass = 0; pass < 3; pass++) {
            const { entries, tags } = await listMarked();
            remaining = entries.length + tags.length;
            if (!remaining) break;
            for (const e of entries) await paced("DELETE", `${BASE}/workspaces/${ws}/time-entries/${e.id}`);
            for (const t of tags) await paced("DELETE", `${BASE}/workspaces/${ws}/tags/${t.id}`);
            await sleep(3000);
        }
        await paced("PUT", `${BASE}/workspaces/${ws}/projects/${projectId}`, { archived: true });
        const gone = await paced("DELETE", `${BASE}/workspaces/${ws}/projects/${projectId}`);
        if (gone.status >= 300) console.log("project delete answered " + gone.status);
        const after = await listMarked();
        remaining = after.entries.length + after.tags.length;
        console.log(`cleanup ${remaining === 0 ? "complete" : "INCOMPLETE: " + remaining + " left"}.`);
    }
    const final = lists.at(-1).list;
    const present = new Map();
    for (const r of [...final.entries, ...final.tags]) present.set(r.marker, (present.get(r.marker) ?? 0) + 1);
    const first = new Map();
    for (const r of [...lists[0].list.entries, ...lists[0].list.tags]) first.set(r.marker, (first.get(r.marker) ?? 0) + 1);
    const summary = { atFirstList: tally(writes, first), atLastList: tally(writes, present) };
    const recording = {
        description: "Whether a write answered 429 changed stored state. Concurrent bursts of uniquely marked time-entry and tag " +
            "creates above the documented per-second limit, recorded on developer.clockify.me with one owner API key. Every " +
            "marked entry and tag was listed 15 s and 75 s after the last write and compared with the answers; then every " +
            "marked record was deleted.",
        environment: "developer",
        recordedAt: new Date().toISOString(),
        producer: "scripts/live/rate-applied-probe.mjs",
        context: { role: "owner", plan, tokenType: "apiKey" },
        stopped,
        lists: lists.map(({ afterMs, entries, tags }) => ({ afterMs, entries, tags })),
        summary,
        rows,
    };
    writeFileSync(values.out, JSON.stringify(recording, null, 1) + "\n");
    console.log(JSON.stringify({ writes: writes.length, stopped, lists: recording.lists, summary }, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
