#!/usr/bin/env node
// Registers the recordings. spec/evidence/live-probe-ledger.json gets an entry for each file: what it is for, its checksum
// and its number of rows. scripts/twin/baseline-inputs.json pins these checksums and the ledger itself.
//   npm run evidence:register                  registers them
//   node scripts/model/register.mjs --check    fails when one is not registered as it is
// Run it when a recording is new, was recorded again or was deleted, then `npm run regenerate`. A file that the model cannot
// read stops it before it writes anything. A registered file keeps its place, its feature and its pool.
// A capture in spec/evidence/cassettes/elevation/ has a registrar of its own, because a person chooses its pool:
// scripts/live/elevation-evidence.mjs --register <pool>. Run this one after it, to pin the changed ledger.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isDirectInvocation } from "../lib/script-files.mjs";
import { verifyPools } from "./pools.mjs";
import { evidenceFiles, supplement } from "./recordings.mjs";

export const LEDGER = "spec/evidence/live-probe-ledger.json", PINS = "scripts/twin/baseline-inputs.json";
const root = new URL("../../", import.meta.url);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const text = value => JSON.stringify(value, null, 2) + "\n";

/**
 * What a new recording is for. The recorders of lags, omissions, repeats and page sizes put it into the name of the file. A recorder that
 * kept the template of each path measured effects. A file without requests, or with another token than an API key, tells
 * about that token.
 */
function featureOf(file, { rows, answers, context }) {
    if (Array.isArray(answers)) return "scopes";
    if (!Array.isArray(rows) || (context?.tokenType ?? "apiKey") !== "apiKey") return "token";
    const templates = rows.filter(({ path }) => path?.includes("{"));
    return /\/(lag|omissions|repeats)-[^/]+$/.exec(file)?.[1] ?? /-(paging)\.json$/.exec(file)?.[1] ??
        (templates.length && templates.every(({ path, request }) => request?.path === path) ? "effects" : "outcomes");
}

function entryOf(cassette, bytes, known) {
    try {
        const data = JSON.parse(bytes), feature = known?.feature ?? featureOf(cassette, data);
        const pool = known?.pool ?? (["scopes", "token"].includes(feature) ? "supplemental" : "measured");
        return { cassette, sha256: sha(bytes), feature, pool, calls: supplement(feature, data).length };
    } catch (error) {
        throw new Error(cassette + ": " + error.message + ". The model cannot read this file, so nothing is registered.");
    }
}

/** The text of the ledger and of the pins for `files`, and what is new in them. `read` gives the bytes of a file, or undefined. */
export function registered({ ledger, pins, files, read }) {
    verifyPools(ledger.elevation);
    const known = new Set([...ledger.elevation.runs, ...ledger.additional].map(({ cassette }) => cassette));
    const added = [], renewed = [], gone = [], additional = [], pinned = { ...pins };
    for (const entry of ledger.additional) {
        const bytes = read(entry.cassette);
        if (bytes === undefined) {
            gone.push(entry);
            delete pinned[entry.cassette];
        } else if (sha(bytes) === entry.sha256) additional.push(entry);
        else {
            additional.push(entryOf(entry.cassette, bytes, entry));
            renewed.push(additional.at(-1));
        }
    }
    for (const file of [...files].filter(file => !known.has(file)).sort()) {
        if (file.startsWith("spec/evidence/cassettes/elevation/")) throw new Error(file + " is a new capture: run node scripts/live/elevation-evidence.mjs --register <pool> first.");
        if (!/^spec\/evidence\/(?:recordings|samples)\//.test(file)) throw new Error(file + " is new, and nothing in it tells its use. Write its entry into " + LEDGER + " by hand, as its neighbours have it, then run this again.");
        added.push(entryOf(file, read(file)));
    }
    additional.push(...added);
    for (const { cassette, sha256 } of additional) if (Object.hasOwn(pinned, cassette) || added.some(entry => entry.cassette === cassette)) pinned[cassette] = sha256;
    const ledgerText = text({ ...ledger, additional });
    pinned[LEDGER] = sha(ledgerText);
    return { added, renewed, gone, texts: [[LEDGER, ledgerText], [PINS, text(Object.fromEntries(Object.entries(pinned).sort(([a], [b]) => a.localeCompare(b))))]] };
}

/** Registers the files of this checkout and says what it did. With `check` it writes nothing and throws when something is to do. */
export function registerRecordings({ print = console.log, check = false } = {}) {
    const read = file => existsSync(new URL(file, root)) ? readFileSync(new URL(file, root)) : undefined;
    const { texts, ...changes } = registered({ ledger: JSON.parse(read(LEDGER)), pins: JSON.parse(read(PINS)), files: evidenceFiles(), read });
    for (const [name, entries] of Object.entries(changes)) for (const { cassette, feature, calls } of entries) print(name + ": " + cassette + " (" + feature + ", " + calls + " rows)");
    const stale = texts.filter(([file, content]) => read(file).toString() !== content);
    if (check && stale.length) throw new Error(stale.map(([file]) => file).join(" and ") + " do not fit the recordings. Run npm run evidence:register, then npm run regenerate");
    for (const [file, content] of stale) writeFileSync(new URL(file, root), content);
    print(stale.length ? "Wrote " + stale.map(([file]) => file).join(" and ") + ". Next: npm run regenerate" : "Nothing to register: the ledger has every recording as it is.");
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    try {
        registerRecordings({ check: process.argv.includes("--check") });
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
