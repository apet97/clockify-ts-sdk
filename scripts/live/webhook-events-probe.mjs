#!/usr/bin/env node
// Records which webhook events one change raises, and the body of each delivery, without a receiver.
//
// The script makes one workspace webhook for each event of a topic. Each points to a path under <base>, an https
// address of your own where nothing answers. Clockify's delivery log (POST /webhooks/{webhookId}/logs) keeps the
// body it sent all the same. The script makes one change at a time, waits, reads the logs, deletes the webhooks, then
// deletes every record it made and reads back that each one is gone.
//
// It changes no workspace setting, no user, no role and no member, and it sends no approval and no time-off request.
// Assignments go to the owner, and the publish call asks for no mail. Every request goes through checkTarget.
//
// Usage: node scripts/live/webhook-events-probe.mjs <topic> <out.json> <base>     topic: entries, records or breaks
// The keys come from roleKeys() (scripts/sealed/live-walk.mjs). The file holds replaced IDs, names, addresses and
// texts. The files of 2026-12-22 are in spec/evidence/webhook-log.
import { writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { roleKeys } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE, checkTarget } from "./developer-recording.mjs";
import { verifyActorRole } from "./elevation.mjs";
import { NAMED, STEPS, TOPICS, must, session } from "./webhook-events-steps.mjs";

const api = "https://developer.clockify.me/api/v1/workspaces/" + DEVELOPER_WORKSPACE;
const between = 550; // at most two requests in a second
const settle = 3_000; // between two changes, so that a delivery belongs to one change
const early = 1_000; // the server's clock is known to half a second
const quota = 30_000;
const identifier = /[0-9a-f]{24}/gi;
/** The settings that the 38 recordings of 2026-12-20 name. */
const settingNames = ["onlyAdminsCreateProject", "onlyAdminsSeeAllTimeEntries", "trackTimeDownToSecond", "approvalSettings", "timeTrackingMode",
    "weekStart", "isProjectPublicByDefault", "lockTimeEntries", "forceProjects", "forceTasks", "forceTags", "forceDescription"];

/**
 * Replaces what names a person, a record or the workspace. `people` maps a user's name or address to its replacement.
 * One redactor serves a whole run, so the same record keeps the same ID in every delivery.
 */
export function redactor(workspaceId, people) {
    const ids = new Map([[workspaceId, "0123456789abcdef01234567"]]), names = new Map();
    const id = (value) => {
        if (!ids.has(value)) ids.set(value, "65f7c3a4b8e8a3000000" + (0x2001 + ids.size - 1).toString(16));
        return ids.get(value);
    };
    // A date, a duration, an enum value, a colour, a zone, a currency, an amount of a balance or a synthetic text.
    const known = /^(?:\d{4}-\d\d-\d\d(?:T[\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?|P[\dTDHMS.]+|[A-Z][A-Z0-9_]*|#[0-9A-Fa-f]{3,6}|Etc\/UTC|zz[ -][\w .-]*|)$/;
    function clean(value, key = "") {
        if (Array.isArray(value)) return value.map((item) => clean(item, key));
        if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clean(item, name)]));
        if (typeof value !== "string") return value;
        if (people.has(value)) return people.get(value);
        if (/^[0-9a-f]{24}$/i.test(value)) return id(value);
        if (known.test(value)) return value.replace(identifier, id);
        if (/email/i.test(key)) return "zz@example.com";
        if (key === "name") {
            if (!names.has(value)) names.set(value, "fixture-name-" + (names.size + 1));
            return names.get(value);
        }
        return "fixture-text";
    }
    return clean;
}

/**
 * The deliveries of each change. `steps` holds the changes with the server time of their request, `logs` the log rows
 * of each event. Clockify sends a refused delivery again, so only the first attempt of a delivery counts.
 */
export function deliveriesOf(steps, logs) {
    const first = new Map();
    for (const { event, rows } of logs) {
        for (const row of rows) {
            const at = Date.parse(row.respondedAt), seen = first.get(row.webhookEventStatusId);
            if (!seen || at < seen.at) first.set(row.webhookEventStatusId, { event, at, body: JSON.parse(row.requestBody) });
        }
    }
    const rows = [...first.values()].sort((a, b) => a.at - b.at);
    return steps.map((step, index) => ({ ...step, deliveries: rows
        .filter(({ at }) => at >= step.at - early && at < (steps[index + 1]?.at ?? Infinity) - early)
        .map(({ event, at, body }) => ({ event, afterMs: at - step.at, body })) }));
}

function transport(keys) {
    let last = 0, sent = 0;
    const skews = [];
    async function call(role, method, tail, body) {
        checkTarget(api + tail);
        await wait(Math.max(0, last + between - Date.now()));
        const form = body instanceof FormData;
        const began = last = Date.now();
        sent++;
        const response = await fetch(api + tail, { method, redirect: "error", signal: AbortSignal.timeout(60_000),
            headers: { "X-Api-Key": keys[role], ...(body !== undefined && !form && { "Content-Type": "application/json" }) },
            body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
        const text = await response.text();
        // Clockify refused the request, so nothing was done: the same request may go again.
        if (response.status === 429) {
            await wait(quota);
            return call(role, method, tail, body);
        }
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        // The server's clock in whole seconds; half a second is its mean error.
        const date = Date.parse(response.headers.get("date"));
        if (Number.isFinite(date)) skews.push(date + 500 - (began + Date.now()) / 2);
        return { status: response.status, ok: response.ok, data, at: began };
    }
    return { call, get sent() { return sent; }, get skew() { return skews.reduce((sum, value) => sum + value, 0) / skews.length; } };
}

async function run(topic, out, base) {
    const events = TOPICS[topic];
    if (!events || !out || !URL.canParse(base) || new URL(base).protocol !== "https:") {
        throw new Error("Usage: node scripts/live/webhook-events-probe.mjs <" + Object.keys(TOPICS).join("|") + "> <out.json> <https base>");
    }
    const keys = roleKeys();
    for (const role of ["owner", "admin", "member"]) if (!keys[role]) throw new Error("no key for " + role);
    const line = transport(keys), { call } = line;
    const before = (await call("owner", "GET", "")).data;
    if (before?.id !== DEVELOPER_WORKSPACE) throw new Error("unexpected_workspace");
    const settingsOf = ({ workspaceSettings: { approvalSettings, ...rest } }) => ({ ...Object.fromEntries(settingNames.map((key) => [key, rest[key] ?? null])),
        // Clockify lists these roles in a changing order.
        approvalSettings: { ...approvalSettings, approvalRoles: [...approvalSettings?.approvalRoles ?? []].sort() } });
    const roster = (await call("owner", "GET", "/users?include-roles=true&page-size=200")).data;
    const work = session(call, { wait: () => wait(settle), log: console.info });
    const hooks = [], left = [], users = {};
    let logs = [], failure;
    try {
        // The first entry of a role names its user. Its project is made first, because the workspace may require one.
        let project;
        if (NAMED[topic].length) {
            project = must(await call("owner", "POST", "/projects", { name: work.name("who"), isPublic: true }), "project");
            work.made("/projects/" + project.id, () => ["PUT", "/projects/" + project.id, { name: work.name("who"), archived: true }]);
        }
        for (const role of NAMED[topic]) {
            const entry = must(await call(role, "POST", "/time-entries",
                { start: "2023-10-10T08:00:00Z", end: "2023-10-10T08:01:00Z", description: "zz-who", projectId: project.id }), "the entry of " + role);
            work.made("/time-entries/" + entry.id);
            verifyActorRole(roster, entry.userId, role);
            users[role] = entry.userId;
        }
        const receiver = new URL("zz-deliveries/" + Math.random().toString(36).slice(2), base).href;
        for (const event of events) {
            const reply = await call("owner", "POST", "/webhooks", { name: "zz-" + hooks.length + "-" + work.stamp, url: receiver,
                triggerSourceType: "WORKSPACE_ID", triggerSource: [DEVELOPER_WORKSPACE], webhookEvent: event });
            if (!reply.ok) throw new Error("the webhook for " + event + " answered " + reply.status + " " + (reply.data?.message ?? ""));
            hooks.push({ event, id: reply.data.id });
        }
        await STEPS[topic]({ ...work, users });
    } catch (error) {
        failure = error;
    }
    // Read the logs also after a failure: what was measured stays measured.
    try {
        await wait(2 * settle);
        for (const { event, id } of hooks) {
            const reply = await call("owner", "POST", "/webhooks/" + id + "/logs?page=0&size=200", { status: "ALL", sortByNewest: false });
            if (reply.ok) logs.push({ event, rows: reply.data });
        }
    } finally {
        for (const { event, id } of hooks) if (!(await call("owner", "DELETE", "/webhooks/" + id)).ok) left.push("webhook " + event);
        for (const { tail, before: first } of work.removals) {
            if (first) await call("owner", ...first());
            const removed = await call("owner", "DELETE", tail);
            // These have no read of one record: the lists below show that they are gone.
            const listed = /^\/(expenses\/categories|user-groups|scheduling)\//.test(tail);
            if (listed ? !removed.ok : (await call("owner", "GET", tail)).ok) left.push(tail);
        }
        const lists = ["/webhooks", ...(topic === "records" ? ["/user-groups?page-size=200", "/expenses/categories?page-size=200",
            "/scheduling/assignments/all?start=2031-02-01T00:00:00Z&end=2031-02-08T00:00:00Z&page-size=200"] : [])];
        for (const list of lists) {
            const { status, data } = await call("owner", "GET", list);
            const mine = JSON.stringify(data ?? "").match(new RegExp("zz-[\\w-]*" + work.stamp + "|zz-assignment", "g"));
            if (status >= 400 || mine) left.push(list + " " + (mine ?? status));
        }
    }
    const after = (await call("owner", "GET", "")).data;
    const people = new Map(roster.flatMap((user) => {
        const role = Object.keys(users).find((key) => users[key] === user.id) ?? "user";
        return [[user.name, "fixture-" + role], [user.email, "fixture-" + role + "@example.com"]];
    }).filter(([text]) => text));
    const clean = redactor(DEVELOPER_WORKSPACE, people);
    const steps = deliveriesOf(work.steps.map((step) => ({ ...step, at: step.at + line.skew })), logs);
    const found = { topic, recordedAt: new Date().toISOString(), environment: "developer", plan: before.featureSubscriptionType, events,
        workspaceSettings: settingsOf(before), settingsUnchanged: JSON.stringify(settingsOf(before)) === JSON.stringify(settingsOf(after)),
        steps: steps.map(({ at: _at, path, deliveries, ...step }) => ({ ...step, path: path.replace(identifier, "{id}"), deliveries: deliveries.map((item) => ({ ...item, afterMs: Math.round(item.afterMs), body: clean(item.body) })) })) };
    const text = JSON.stringify(found, null, 1) + "\n";
    const secrets = [DEVELOPER_WORKSPACE, ...Object.values(keys), ...[...people.keys()].filter((item) => item.length > 3)];
    if (secrets.some((secret) => text.includes(secret))) throw new Error("unsafe_evidence");
    writeFileSync(out, text);
    console.info("requests", line.sent, "changes", steps.length, "deliveries", steps.reduce((sum, step) => sum + step.deliveries.length, 0), "left behind", left.length ? left : "nothing");
    if (failure) throw failure;
    if (left.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await run(...process.argv.slice(2));
