#!/usr/bin/env node
// Records how Clockify answers while a person changes one workspace setting. This script never changes a setting.
//
//   node scripts/live/settings-session.mjs --baseline            Stores the settings as they are, before the first change.
//   node scripts/live/settings-session.mjs --check <state>       Says whether exactly this state differs from the baseline.
//   node scripts/live/settings-session.mjs <state> --out <file>  Records the state, in these steps:
//       1. it stops unless the settings are the baseline, and makes its records;
//       2. it prints READY and reads the settings each second until exactly this state differs from the baseline;
//       3. it sends the requests of the state and prints DONE;
//       4. it waits until the settings are the baseline again, and removes its records.
//   node scripts/live/settings-session.mjs <state> --trial --out <file>
//       Sends the same requests under the baseline, to find a wrong form before the setting is changed.
//
// The API key of each role comes from the environment. Whoever changes the setting holds the settings lock, so the writes of this
// script do not wait for it. --wait <minutes> is the longest wait for each of the two changes (15). --limit <seconds> is the
// longest time for step 3 (120). --allow <path,path> names settings that may differ too. The states are in
// whole-reply-settings.mjs. A row that was made before the change has `settings: "baseline"`, and `context.baseline` holds
// the values that the changed settings had then.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { roleKeys } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE as ws } from "./developer-recording.mjs";
import { orderedSettings } from "./reads-probe.mjs";
import { LOCK, makeLockFolder } from "./whole-reply-helpers.mjs";
import { record, sender } from "./whole-reply-probe.mjs";
import { states } from "./whole-reply-settings.mjs";

const BASELINE = dirname(LOCK) + "/settings-baseline.json";

/** Each value of the settings by its path. A list is one value, and its order does not count. */
export function valuesOf(settings, path = "") {
    return Object.entries(settings).flatMap(([key, value]) => value !== null && typeof value === "object" && !Array.isArray(value) ?
        valuesOf(value, path + key + ".") : [[path + key, orderedSettings(value)]]);
}

/** The settings that differ, by path: { from, to }. */
export function changesOf(before, now) {
    const [from, to] = [before, now].map((settings) => new Map(valuesOf(settings)));
    return Object.fromEntries([...new Set([...from.keys(), ...to.keys()])].filter((path) => !isDeepStrictEqual(from.get(path), to.get(path)))
        .map((path) => [path, { from: from.get(path), to: to.get(path) }]));
}

/** Compares the changes with a state: `missing` lists what the state still needs, `other` what it does not allow. */
export function compare({ wants, follows = [] }, changes, allowed = []) {
    const fits = (wanted, value) => typeof wanted === "function" ? wanted(value) : isDeepStrictEqual(wanted, value);
    return { missing: Object.keys(wants).filter((path) => !changes[path] || !fits(wants[path], changes[path].to)),
        other: Object.keys(changes).filter((path) => !Object.hasOwn(wants, path) && !follows.includes(path) && !allowed.includes(path)) };
}

const text = (changes) => Object.entries(changes).map(([path, { from, to }]) => path + " " + JSON.stringify(from) + " -> " + JSON.stringify(to)).join(", ") || "none";

async function main() {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { baseline: { type: "boolean" }, check: { type: "string" }, trial: { type: "boolean" },
        out: { type: "string" }, wait: { type: "string", default: "15" }, limit: { type: "string", default: "120" }, allow: { type: "string", default: "" } } });
    const keys = roleKeys(), send = sender(keys, { ownChange: true });
    const read = async () => {
        const { data } = await send("owner", "GET", "/workspaces/" + ws);
        if (data?.id !== ws) throw new Error("the owner's key does not open the developer workspace");
        return data.workspaceSettings;
    };
    if (values.baseline) {
        if (existsSync(LOCK)) throw new Error("somebody changes a setting now: " + LOCK);
        const settings = await read();
        if (existsSync(BASELINE)) {
            const changes = changesOf(JSON.parse(readFileSync(BASELINE, "utf8")), settings);
            if (Object.keys(changes).length) throw new Error("the stored baseline differs from the workspace (" + text(changes) + "). Restore the setting, or delete " + BASELINE);
        }
        makeLockFolder();
        writeFileSync(BASELINE, JSON.stringify(settings, null, 1) + "\n");
        console.log("baseline stored: " + valuesOf(settings).length + " settings");
        return;
    }
    const name = values.check ?? positionals[0], state = Object.hasOwn(states, name ?? "") ? states[name] : undefined;
    if (!state || (!values.check && !values.out)) throw new Error("usage: --baseline | --check <state> | <state> --out <file> [--trial]. States: " + Object.keys(states).join(", "));
    if (!existsSync(BASELINE)) throw new Error("no baseline: run --baseline first");
    const baseline = JSON.parse(readFileSync(BASELINE, "utf8")), allowed = values.allow.split(",").filter(Boolean);
    const look = async () => {
        const settings = await read(), changes = changesOf(baseline, settings);
        return { settings, changes, ...compare(state, changes, allowed) };
    };
    if (values.check) {
        const { changes, missing, other } = await look();
        console.log("changed: " + text(changes));
        if (missing.length || other.length) throw new Error("NOT the state " + name + (missing.length ? ". Missing: " + missing.join(", ") : "") + (other.length ? ". Not allowed: " + other.join(", ") : ""));
        console.log("exactly the state " + name);
        return;
    }

    const first = await look();
    if (Object.keys(first.changes).length) throw new Error("the settings are not the baseline: " + text(first.changes));
    let seen;
    /** Waits until `done` holds for the settings, and says once what is in the way. */
    async function until(done, late) {
        for (let last = "", end = Date.now() + Number(values.wait) * 60_000; ;) {
            const now = await look(), said = "changed: " + text(now.changes) + (now.other.length ? ". Not allowed: " + now.other.join(", ") : "");
            if (done(now)) return now;
            if (Object.keys(now.changes).length && said !== last) console.log(last = said);
            if (Date.now() > end) throw new Error(late);
            await wait(1_000);
        }
    }
    const topic = { description: state.description, prefix: state.prefix, async run(run) {
        run.always({ settings: "baseline" });
        const kit = await state.prepare?.(run);
        const cases = (settings) => {
            const since = Date.now(), inTime = (send) => (...request) => {
                if (Date.now() - since > Number(values.limit) * 1000) throw new Error("stopped: the requests took longer than " + values.limit + " s");
                return send(...request);
            };
            return state.cases({ ...run, call: inTime(run.call), make: inTime(run.make) }, kit, settings);
        };
        if (values.trial) return cases(first.settings);
        console.log("READY " + name + ": " + state.change + ". I wait " + values.wait + " minutes at most.");
        seen = await until(({ missing, other }) => !missing.length && !other.length, "the state " + name + " did not come");
        const since = Date.now();
        run.always({});
        try {
            await cases(seen.settings);
        } finally {
            console.log("DONE " + name + " after " + ((Date.now() - since) / 1000).toFixed(1) + " s: restore the setting now.");
            await until(({ changes }) => !Object.keys(changes).length, "the setting was not restored");
            console.log("the settings are the baseline again");
        }
    } };
    await record(topic, name, values.out, { keys, send, producer: "scripts/live/settings-session.mjs", during: () => seen && { settings: seen.settings,
        head: { baseline: Object.fromEntries(Object.entries(seen.changes).map(([path, { from }]) => [path, from])) } } });
}

if (process.argv[1] && import.meta.filename === process.argv[1]) await main().catch((error) => { console.error(error.message); process.exitCode = 1; });
