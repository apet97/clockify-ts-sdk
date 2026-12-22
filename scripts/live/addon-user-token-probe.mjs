#!/usr/bin/env node
// Measures who a request with an add-on token acts as on developer.clockify.me:
//   exchange      POST {backendUrl}/addon/user/{userId}/token, which turns the installation token into a user token
//   comparisons   one request with a person's API key and the same request with that person's user token
//   installation  the installation token on operations that mean "the caller"
// `--part expenses` asks one question only: whose expenses does the list show to each credential?
// `--part closed` sends the operations that no installation token reaches with the user token of each role, and asks the
// exchange about two credentials and about unusual IDs of 24 characters.
//
// Usage: ~/clockify-platform/.local/live.sh node scripts/live/addon-user-token-probe.mjs --out <file> [--part expenses|closed]
// The installation token comes from a copy of the test add-on's encrypted store, the API keys from the key file. Tokens
// and keys stay in the memory of this process. User tokens are made only for the people whose keys the key file holds.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { projectEvidence } from "../../testkit/cassettes.mjs";
import { roleKeys } from "../sealed/live-walk.mjs";
import { claimsOf, describeClaims, settingsOf } from "./addon-token-probe.mjs";
import { DEVELOPER_WORKSPACE as ws, checkTarget, evidenceText } from "./developer-recording.mjs";
import { verifyActorRole } from "./elevation.mjs";

const host = "https://developer.clockify.me";
const api = host + "/api/v1", reports = host + "/report/v1";
const platform = homedir() + "/clockify-platform/";
const settingsLock = platform + "mission/runs/R12/settings.lock";
const absentId = "5f0000000000000000000001", notHexadecimal = "z".repeat(24);
const identifiers = /[0-9a-f]{24}/g;
const paceMs = 550, settleMs = 5_000, limitedMs = 30_000;
const roles = ["owner", "admin", "team_manager", "member"];
/** The cases of each role. The member gets every case: a plain member has the fewest rights. */
const plans = {
    owner: ["me", "entry", "remove", "summary", "expenses", "webhooks", "share"],
    admin: ["me", "change", "remove", "summary", "invoices", "expenses", "webhooks"],
    team_manager: ["me", "users", "entry", "change", "remove", "project", "summary", "invoices", "expenses", "categories", "approvals", "entries", "entryFor"],
};

/** Throws unless the URL is a route of the pinned workspace, the current user, a read of the caller's workspaces, or a token exchange for an allowed ID. */
export function checkUrl(url, exchangeIds, method = "GET") {
    if (url === api + "/user" || (url === api + "/workspaces" && method === "GET")) return;
    const exchange = /^https:\/\/developer\.clockify\.me\/api\/(?:v1\/)?addon\/user\/([^/?#]+)\/token$/.exec(url);
    if (exchange) {
        if (!exchangeIds.has(exchange[1])) throw new Error("exchange_for_another_person");
        return;
    }
    checkTarget(url);
}

/** The same value with every list in one fixed order. Clockify gives some lists in another order at each call. */
export function ordered(value) {
    if (Array.isArray(value)) return value.map(ordered).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])]));
}

/** The paths at which two JSON values differ, with [] for any list index. */
export function differences(a, b, path = "") {
    if (isDeepStrictEqual(a, b)) return [];
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
        return [...new Set(a.flatMap((item, index) => differences(item, b[index], path + "[]")))];
    }
    const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
    if (plain(a) && plain(b)) {
        return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
            differences(a[key], b[key], path ? path + "." + key : key));
    }
    return [path || "(whole body)"];
}

/** Lists keep their length and first two rows: the recording shows the form of an answer, not the workspace's records. */
export function shortened(value) {
    if (Array.isArray(value)) {
        return value.length > 2 ? { listLength: value.length, first: value.slice(0, 2).map(shortened) } : value.map(shortened);
    }
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shortened(item)]));
}

/** The installation of the test add-on, decrypted from a copy of its store. The store itself is only read. */
export async function installation() {
    const sdk = platform + "addon-ts-sdk/addon-sdk/dist/esm/";
    const { createClockifyAesGcmTokenCodec, wrapClockifyInstallationStoreWithEncryption } = await import(sdk + "index.js");
    const { createSqliteClockifyStores, sql } = await import(sdk + "stores/sqlite.js");
    const folder = mkdtempSync(join(tmpdir(), "c-tokens-"));
    try {
        const store = platform + ".local/harness/";
        for (const suffix of ["", "-wal"]) {
            if (existsSync(store + "installations.sqlite" + suffix)) copyFileSync(store + "installations.sqlite" + suffix, folder + "/db" + suffix);
        }
        const key = await crypto.subtle.importKey("raw", readFileSync(store + "key"), "AES-GCM", false, ["encrypt", "decrypt"]);
        const { db, installations, close } = await createSqliteClockifyStores(folder + "/db");
        try {
            const open = wrapClockifyInstallationStoreWithEncryption(installations, createClockifyAesGcmTokenCodec(key));
            const rows = await db.run(sql("SELECT workspace_id, addon_id, status FROM clockify_installations ORDER BY installed_at DESC"));
            const found = rows.find((row) => row.workspace_id === ws && row.status === "ACTIVE");
            if (!found) throw new Error("no_active_installation");
            return await open.load(ws, String(found.addon_id));
        } finally {
            close();
        }
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
}

async function main() {
    const { values } = parseArgs({ options: { out: { type: "string" }, part: { type: "string", default: "all" } } });
    if (!values.out || !["all", "expenses", "closed"].includes(values.part)) throw new Error("usage: see the header");
    if (existsSync(settingsLock)) throw new Error("the workspace settings are locked by another run");
    const keys = roleKeys();
    const { authToken } = await installation();
    const claims = claimsOf(authToken);
    if (claims.workspaceId !== ws) throw new Error("The token is not for the developer workspace");
    const secrets = [authToken, ...Object.values(keys)], personal = [];

    const names = new Map([[ws, "<workspace>"], [claims.addonId, "<add-on>"], [claims.user, "<add-on user>"], [absentId, "<nobody>"]]);
    const { clean } = projectEvidence(ws, { reports: true });
    const labelled = (text) => text.replaceAll(claims.sub, "<manifest key>").replace(identifiers, (id) => names.get(id) ?? "<id>");
    // The projection gives every ID an ordinal. The recording names the ordinals of the people and of the test records.
    const ordinal = (id) => clean(id, "id");
    const people = {}, profiles = {};
    const queryOf = ({ search, searchParams }) => search ? { query: JSON.parse(JSON.stringify(Object.fromEntries(searchParams)).replace(identifiers, ordinal)) } : {};
    const exchangeIds = new Set([absentId, claims.user, "not-an-id", notHexadecimal]);
    let sent = 0;

    async function send(credential, method, url, body) {
        checkUrl(url, exchangeIds, method);
        await wait(paceMs);
        sent++;
        const response = await fetch(url, { method, redirect: "error", signal: AbortSignal.timeout(30_000),
            headers: { ...credential, ...(body !== undefined && { "Content-Type": "application/json" }) },
            body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await response.text();
        if (response.status === 429) {
            await wait(limitedMs);
            throw new Error("rate_limited");
        }
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { /* the answer is no JSON; the caller sees the text */ }
        return { status: response.status, data, text, type: response.headers.get("Content-Type") };
    }
    const byKey = (role) => ({ "X-Api-Key": keys[role] });
    const byToken = (token) => ({ "X-Addon-Token": token });
    const root = api + "/workspaces/" + ws, reportRoot = reports + "/workspaces/" + ws;
    const answer = ({ status, data, text }) => status >= 400 ?
        { status, ...(data && typeof data === "object" ? { code: data.code ?? null, message: labelled(String(data.message ?? "")) } :
            { text: labelled(text.slice(0, 200)) }) } :
        { status, response: shortened(clean(data)) };

    // Who is who. Each API key must hold the role that it is recorded with.
    const roster = (await send(byKey("owner"), "GET", root + "/users?include-roles=true&page-size=200")).data;
    const ids = {};
    for (const role of [...roles, "project_manager"]) {
        const me = (await send(byKey(role), "GET", api + "/user")).data;
        // The key of the project manager holds no role on 2026-12-22: it takes part only as another plain member.
        const as = role === "project_manager" ? "other member" : role;
        verifyActorRole(roster, me.id, as === "other member" ? "member" : role);
        ids[as] = me.id;
        names.set(me.id, `<${as}>`);
        people[as] = ordinal(me.id);
        exchangeIds.add(me.id).add(me.id.toUpperCase());
        names.set(me.id.toUpperCase(), `<${as}, in upper case>`);
        profiles[as] = me;
        personal.push(me.id, me.email, me.name);
    }
    people["add-on user"] = ordinal(claims.user);
    const before = await send(byKey("owner"), "GET", root);
    const plan = String(before.data.featureSubscriptionType).split("_")[0];

    const exchange = [], comparisons = [], installed = [], leftBehind = [];
    const exchangeUrl = (id, version = "") => host + "/api" + version + "/addon/user/" + id + "/token";
    const tokens = {};
    async function trade(name, credential, id, version) {
        const url = exchangeUrl(id, version);
        const reply = await send(credential, "POST", url);
        const token = typeof reply.data === "string" ? reply.data : reply.text.trim();
        const issued = reply.status < 300 && token.split(".").length === 3;
        if (issued) secrets.push(token);
        exchange.push({ case: name, method: "POST", path: "/api" + (version ?? "") + "/addon/user/" + (names.get(id) ?? id) + "/token", status: reply.status,
            contentType: reply.type, ...(issued ? { body: typeof reply.data === "string" ? "a JSON string that holds the token" : "the bare token",
                claims: JSON.parse(labelled(JSON.stringify(describeClaims(claimsOf(token))))) } : { body: labelled(reply.text.slice(0, 300)) }) });
        return issued ? token : undefined;
    }
    for (const role of roles) {
        tokens[role] = await trade(`the installation token, for the ${role}`, byToken(authToken), ids[role]);
        if (!tokens[role]) throw new Error("no_user_token " + role);
    }
    async function exchangeCases() {
        await trade("the installation token, on the versioned base URL", byToken(authToken), ids.member, "/v1");
        await trade("the installation token, for the add-on's own user", byToken(authToken), claims.user);
        await trade("the installation token, for an ID that no user has", byToken(authToken), absentId);
        await trade("the installation token, for a malformed ID", byToken(authToken), "not-an-id");
        await trade("the member's user token, for the member", byToken(tokens.member), ids.member);
        await trade("the member's user token, for the owner", byToken(tokens.member), ids.owner);
        await trade("the owner's user token, for the member", byToken(tokens.owner), ids.member);
        await trade("the admin's user token, for the owner", byToken(tokens.admin), ids.owner);
        await trade("the team manager's user token, for the member", byToken(tokens.team_manager), ids.member);
        await trade("the owner's API key, for the member", byKey("owner"), ids.member);
        await trade("a token that Clockify did not sign", byToken("e30.e30.e30"), ids.member);
        await trade("no credential", {}, ids.member);
    }

    const mark = "zz-sdk-test-tokens-" + Date.now().toString(36) + "-";
    const made = [];
    const kinds = { projects: "/projects", entries: "/time-entries", tags: "/tags", sharedReports: "/shared-reports", webhooks: "/webhooks", fields: "/custom-fields" };
    const keep = (kind, reply, name, by = "owner") => {
        if (reply.status < 300 && typeof reply.data?.id === "string") made.push({ kind, id: reply.data.id, name, by });
        return reply;
    };
    const baseOf = (kind) => (kind === "sharedReports" ? reportRoot : root) + kinds[kind];
    async function remove(record) {
        const url = baseOf(record.kind) + "/" + record.id, owner = byKey("owner");
        if (record.kind === "projects") await send(owner, "PUT", url, { name: record.name, archived: true });
        const { status } = await send(owner, "DELETE", url);
        // A record that a compared request deleted is already gone (400, "Time entry doesn't belong to Workspace").
        if (status >= 300 && !(["entries", "webhooks"].includes(record.kind) && status === 400)) leftBehind.push(record.kind + " " + status);
    }
    const day = "2024-02-06T", interval = (hour) => ({ start: day + hour + ":00:00Z", end: day + hour + ":30:00Z" });

    async function compare(role, name, method, url, body, { kind, target, note, facts } = {}) {
        // A write that makes or removes a record needs one record, or one name, for each credential.
        const at = (value, index) => typeof value === "function" ? value(index) : value;
        const replies = [];
        for (const [index, credential] of [byKey(role), byToken(tokens[role])].entries()) {
            replies[index] = await send(credential, method, at(url, index), at(body, index));
            if (kind) keep(kind, replies[index], at(body, index)?.name);
        }
        const same = (index) => {
            let text = replies[index].text;
            const own = [replies[index].data?.id, target?.[index]].filter((id) => kind || target ? typeof id === "string" : false);
            for (const id of own) text = text.replaceAll(id, "<record>");
            const label = at(body, index)?.name;
            if (kind && label) text = text.replaceAll(label, "<name>");
            try { return JSON.parse(text); } catch { return text; }
        };
        const differs = differences(ordered(same(0)), ordered(same(1)));
        const shown = new URL(at(url, 0));
        comparisons.push({ operation: name, role, method, path: shown.pathname.replace(/^\/(?:api|report)\/v1/, "").replace(identifiers, ordinal),
            ...queryOf(shown), ...(body !== undefined && { body: clean(at(body, 0)) }),
            ...(note && { note }), apiKey: { ...answer(replies[0]), ...facts?.(replies[0]) }, userToken: { ...answer(replies[1]), ...facts?.(replies[1]) },
            equal: replies[0].status === replies[1].status && !differs.length, ...(differs.length && { differs }) });
        console.info(role, name, replies[0].status, replies[1].status, differs.join(" "));
        return replies;
    }
    async function asAddon(operation, name, method, url, body, { kind, facts } = {}) {
        const reply = await send(byToken(authToken), method, url, body);
        if (kind) keep(kind, reply, body?.name, "installation");
        const shown = new URL(url);
        installed.push({ operation, case: name, method, path: shown.pathname.replace(/^\/(?:api|report)\/v1/, "").replace(identifiers, ordinal),
            ...queryOf(shown), ...(body !== undefined && { body: clean(body) }), ...answer(reply), ...facts?.(reply) });
        console.info("installation", operation, reply.status);
        return reply;
    }

    async function allCases() {
        await exchangeCases();
        const owner = byKey("owner");
        const project = keep("projects", await send(owner, "POST", root + "/projects", { name: mark + "project", isPublic: true, billable: true,
            hourlyRate: { amount: 5000 } }), mark + "project").data;
        const entry = async (credential, name, hour, url = root + "/time-entries") => keep("entries", await send(credential, "POST", url,
            { ...interval(hour), projectId: project.id, description: mark + name, billable: true })).data;
        const ownersEntry = await entry(owner, "owner", "08");
        const membersEntry = await entry(byKey("member"), "member", "09");
        const doomed = {};
        for (const [role, hours] of [["owner", ["10", "11"]], ["admin", ["12", "13"]]]) {
            doomed[role] = [];
            for (const hour of hours) doomed[role].push((await entry(byKey("member"), "deleted-by-" + role + "-" + hour, hour)).id);
        }
        await wait(settleMs);

        const window = { dateRangeStart: day + "00:00:00.000Z", dateRangeEnd: day + "23:59:59.999Z", timeZone: "UTC", exportType: "JSON",
            amountShown: "EARNED", projects: { ids: [project.id], contains: "CONTAINS", status: "ALL" } };
        const changed = (hour) => ({ ...interval(hour), projectId: project.id, description: mark + "changed", billable: true });
        for (const role of roles) {
            const another = role === "owner" ? membersEntry : ownersEntry, note = `an entry of the ${role === "owner" ? "member" : "owner"}`;
            const gone = doomed[role] ?? [another.id, another.id];
            const read = (name, tail, ...rest) => [name, "GET", root + tail, ...rest];
            const cases = {
                me: ["users.getCurrentUser", "GET", api + "/user"],
                users: read("users.list", "/users?page-size=50"),
                entry: read("timeEntries.get", "/time-entries/" + another.id, undefined, { note }),
                change: ["timeEntries.update", "PUT", root + "/time-entries/" + another.id, changed(role === "owner" ? "09" : "08"), { note }],
                remove: ["timeEntries.delete", "DELETE", (i) => root + "/time-entries/" + gone[i], undefined,
                    { note: doomed[role] ? "an entry of the member" : note, target: gone }],
                project: ["projects.create", "POST", root + "/projects", (i) => ({ name: mark + role + i, isPublic: true, color: "#0B83D9" }), { kind: "projects" }],
                summary: ["reports.summary", "POST", reportRoot + "/reports/summary", { ...window, summaryFilter: { groups: ["USER"] } }],
                detailed: ["reports.detailed", "POST", reportRoot + "/reports/detailed", { ...window, detailedFilter: { page: 1, pageSize: 5 } }],
                invoices: read("invoices.list", "/invoices?page-size=2"),
                expenses: read("expenses.list", "/expenses?page-size=2"),
                categories: read("expenses.listCategories", "/expenses/categories?page-size=2"),
                webhooks: read("webhooks.list", "/webhooks"),
                approve: ["approvals.updateStatus", "PATCH", root + "/approval-requests/" + absentId, { state: "APPROVED" },
                    { note: "an approval request that does not exist" }],
                approvals: read("approvals.list", "/approval-requests?page-size=2"),
                shared: ["sharedReports.list", "GET", reportRoot + "/shared-reports?page=1&pageSize=2"],
                share: ["sharedReports.create", "POST", reportRoot + "/shared-reports", (i) => ({ name: mark + "shared" + i, isPublic: false,
                    fixedDate: true, type: "SUMMARY", filter: { ...window, summaryFilter: { groups: ["USER"] } } }), { kind: "sharedReports" }],
                entries: read("timeEntries.listForUser", "/user/" + ids.owner + "/time-entries?page-size=2", undefined, { note: "the owner's entries" }),
                entryFor: ["timeEntries.createForUser", "POST", root + "/user/" + ids.owner + "/time-entries", { ...interval("14"),
                    projectId: project.id, description: mark + "for-owner-by-" + role }, { kind: "entries", note: "an entry for the owner" }],
                own: ["timeEntries.create", "POST", root + "/time-entries", { ...interval("16"), projectId: project.id,
                    description: mark + "own-" + role }, { kind: "entries", note: "an entry of the caller" }],
                groups: read("userGroups.list", "/user-groups?page-size=5"),
                projects: read("projects.list", "/projects?name=" + mark + "project"),
                tag: ["tags.create", "POST", root + "/tags", (i) => ({ name: mark + "tag-" + role + i }), { kind: "tags" }],
                workspace: read("workspaces.get", ""),
                holidays: read("holidays.list", "/holidays"),
                inPeriod: read("holidays.listInPeriod", "/holidays/in-period?assigned-to=" + ids[role] + "&start=2026-01-01T00:00:00Z&end=2026-12-31T23:59:59Z"),
                policies: read("timeOffPolicies.list", "/time-off/policies"),
                requests: ["timeOff.list", "POST", root + "/time-off/requests", { start: "2031-05-01T00:00:00Z", end: "2031-05-31T00:00:00Z", page: 1, pageSize: 50 }],
                balance: read("balances.getForUser", "/time-off/balance/user/" + ids[role] + "?page-size=5"),
                assignments: read("scheduling.list", "/scheduling/assignments/all?start=2023-01-01T00:00:00Z&end=2023-01-31T23:59:59Z"),
                fields: read("customFields.list", "/custom-fields"),
                clients: read("clients.list", "/clients?page-size=2"),
            };
            for (const name of plans[role] ?? Object.keys(cases)) {
                // Sharing a report is the owner's case: it asks what the installation token may not do.
                if (role === "member" && name === "share") continue;
                const [first] = await compare(role, ...cases[name]);
                if (name === "remove" && !doomed[role] && first.status < 300) throw new Error("a_refusal_was_expected");
            }
        }

        await asAddon("users.getCurrentUser", "the current user", "GET", api + "/user", undefined, { facts: ({ data }) => ({
            fields: Object.keys(data).sort(), idOf: Object.keys(ids).find((who) => ids[who] === data.id) ?? (data.id === claims.user ? "add-on user" : "unknown"),
            differsFromTheAnswerToTheOwnersKey: differences(ordered(profiles.owner), ordered(data)) }) });
        // A second timer would stop the first one, and the timer may be a person's.
        const running = await send(owner, "GET", root + "/user/" + ids.owner + "/time-entries?in-progress=true");
        if (running.status !== 200 || running.data.length) throw new Error("the owner has a running timer");
        const now = (later = 0) => new Date(Date.now() + later).toISOString().replace(/\.\d+Z/, "Z");
        const timer = await asAddon("timeEntries.create", "a timer without a user", "POST", root + "/time-entries",
            { start: now(), projectId: project.id, description: mark + "addon-timer" }, { kind: "entries" });
        for (const [who, id] of [["the add-on's own user", claims.user], ["the user that the timer names", timer.data.userId]]) {
            await asAddon("timeEntries.updateForUser", "stop the timer of " + who, "PATCH", root + "/user/" + id + "/time-entries", { end: now(1_000) });
        }
        await asAddon("timeEntries.create", "a stopped entry without a user", "POST", root + "/time-entries",
            { ...interval("17"), projectId: project.id, description: mark + "addon-entry" }, { kind: "entries" });
        await wait(settleMs);
        await asAddon("timeEntries.listForUser", "the entries of the add-on's own user", "GET", root + "/user/" + claims.user + "/time-entries?page-size=2");
        await asAddon("timeEntries.createForUser", "an entry for the member", "POST", root + "/user/" + ids.member + "/time-entries",
            { ...interval("18"), projectId: project.id, description: mark + "addon-for-member" }, { kind: "entries" });
        await asAddon("timeEntries.get", "the owner's entry", "GET", root + "/time-entries/" + ownersEntry.id);
        await asAddon("timeEntries.update", "the owner's entry", "PUT", root + "/time-entries/" + ownersEntry.id,
            { ...interval("08"), projectId: project.id, description: mark + "changed-by-addon", billable: true });
        await asAddon("timeEntries.delete", "the owner's entry", "DELETE", root + "/time-entries/" + ownersEntry.id);
        await asAddon("projects.create", "a project", "POST", root + "/projects", { name: mark + "addon-project", isPublic: true }, { kind: "projects" });
        await asAddon("approvals.submit", "an empty request: it cannot create an approval, so no mail follows", "POST", root + "/approval-requests", {});
        await asAddon("timeOff.submit", "a policy that does not exist, so no mail follows", "POST", root + "/time-off/policies/" + absentId + "/requests",
            { note: "", timeOffPeriod: { period: { start: "2024-02-06T00:00:00Z", end: "2024-02-06T23:59:59Z" } } });
        await asAddon("approvals.updateStatus", "an approval request that does not exist", "PATCH", root + "/approval-requests/" + absentId, { state: "APPROVED" });
    }

    /** The list with the largest page size: how many expenses it holds, and whose they are. */
    async function expenseCases() {
        const list = root + "/expenses?page-size=200", nameOf = (id) => Object.keys(ids).find((who) => ids[who] === id) ?? "another person";
        const facts = ({ status, data }) => status >= 300 ? {} : { count: data.expenses.count, listed: data.expenses.expenses.length,
            listedOf: data.expenses.expenses.reduce((sum, row) => ({ ...sum, [nameOf(row.userId)]: (sum[nameOf(row.userId)] ?? 0) + 1 }), {}) };
        for (const role of ["owner", "admin", "team_manager", "member"]) await compare(role, "expenses.list", "GET", list, undefined, { facts });
        const { data } = await asAddon("expenses.list", "every expense", "GET", list, undefined, { facts });
        await compare("owner", "expenses.list", "GET", list + "&user-id=" + ids.member, undefined, { facts, note: "the member's expenses" });
        await compare("member", "expenses.list", "GET", list + "&user-id=" + ids.member, undefined, { facts, note: "the caller's expenses" });
        const own = data.expenses.expenses.find((row) => row.userId === ids.member);
        if (own) await compare("member", "expenses.get", "GET", root + "/expenses/" + own.id, undefined, { note: "an expense of the caller" });
        const addonUsers = await trade("the installation token, for the add-on's own user", byToken(authToken), claims.user);
        const reply = await send(byToken(addonUsers), "GET", api + "/user");
        installed.push({ operation: "users.getCurrentUser", case: "the user token of the add-on's own user", method: "GET", path: "/user", ...answer(reply),
            idIs: reply.data?.id === claims.user ? "add-on user" : nameOf(reply.data?.id) });
    }

    /** The operations that no installation token reaches. A body is empty, names a record that does not exist, or makes a record of this run. */
    async function closedCases() {
        const both = (role, token) => ({ ...byKey(role), ...byToken(token) });
        await trade("the installation token and the owner's API key, for the member", both("owner", authToken), ids.member);
        await trade("the member's user token and the member's API key, for the member", both("member", tokens.member), ids.member);
        await trade("the installation token, for the member's ID in upper case", byToken(authToken), ids.member.toUpperCase());
        await trade("the installation token, for 24 characters that are not hexadecimal", byToken(authToken), notHexadecimal);
        const me = await send(both("owner", tokens.member), "GET", api + "/user");
        installed.push({ operation: "users.getCurrentUser", case: "the owner's API key and the member's user token", method: "GET", path: "/user", ...answer(me) });

        const day = "2024-02-06T", period = "?type=TAGS&start=" + day + "00:00:00Z&end=" + day + "23:59:59Z", none = { note: "a record that does not exist" }, note = "a complete body";
        const hookOf = (name) => ({ name, url: "https://example.invalid/zz", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [ws] });
        const balance = "/time-off/balance/assignment", oneBalance = balance + "/" + absentId + "/user/" + ids.member + "/policy/" + absentId;
        for (const role of roles.toReversed()) {
            // The owner's own webhooks. Two of them for the role, because a compared request can delete one.
            const hooks = [];
            for (const index of [0, 1]) hooks.push(keep("webhooks", await send(byKey("owner"), "POST", root + "/webhooks", hookOf("zz-closed-" + role + index)), "zz-closed").data.id);
            const hook = root + "/webhooks/" + hooks[0];
            const list = await send(byToken(tokens[role]), "GET", api + "/workspaces");
            comparisons.push({ operation: "workspaces.list", role, method: "GET", path: "/workspaces", userToken: list.status < 300 ? { status: list.status, listLength: list.data.length } : answer(list) });
            const addon = await send(byToken(tokens[role]), "GET", root + "/addons/" + claims.addonId + "/webhooks");
            comparisons.push({ operation: "webhooks.listForAddon", role, method: "GET", path: "/workspaces/{workspaceId}/addons/{addonId}/webhooks", userToken: addon.status < 300 ? { status: addon.status, count: addon.data.webhooks?.length } : answer(addon) });
            for (const [name, method, url, body, more] of [
                ["webhooks.list", "GET", root + "/webhooks"],
                ["webhooks.create", "POST", root + "/webhooks", {}],
                ["webhooks.create", "POST", root + "/webhooks", (i) => hookOf("zz-closed-new-" + role + i), { kind: "webhooks", note }],
                ["webhooks.get", "GET", hook],
                ["webhooks.update", "PUT", hook, {}],
                ["webhooks.update", "PUT", hook, hookOf("zz-closed-" + role + 0), { note }],
                ["webhooks.searchLogs", "POST", hook + "/logs", {}],
                ["webhooks.getWebhookEventStatusesWithLatestLog", "GET", hook + "/statuses"],
                ["webhooks.updateToken", "PATCH", hook + "/token"],
                ["webhooks.delete", "DELETE", (i) => root + "/webhooks/" + hooks[i], undefined, { target: hooks }],
                ["workspaces.addUser", "POST", root + "/users?send-email=false", {}],
                ["workspaces.addLimitedUsersWithInfo", "POST", root + "/limited-users", {}],
                ["customFields.createForWorkspace", "POST", root + "/custom-fields", {}],
                ["customFields.createForWorkspace", "POST", root + "/custom-fields", (i) => ({ name: mark + role + i, type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" }), { kind: "fields", note }],
                ["customFields.deleteForWorkspace", "DELETE", root + "/custom-fields/" + absentId, undefined, none],
                ["entityChangesExperimental.listCreated", "GET", root + "/entities/created" + period],
                ["entityChangesExperimental.listUpdated", "GET", root + "/entities/updated" + period],
                ["entityChangesExperimental.listDeleted", "GET", root + "/entities/deleted" + period],
                ["templateDeprecated.getTemplates", "GET", root + "/templates"],
                ["templateDeprecated.getTemplate", "GET", root + "/templates/" + absentId, undefined, none],
                ["templateDeprecated.createMany", "POST", root + "/templates", []],
                ["templateDeprecated.createMany", "POST", root + "/templates", [{ name: mark + "template", projectsAndTasks: [{ projectId: absentId }] }], { note: "a project that does not exist" }],
                ["balanceAssignment.createBalanceAssignment", "POST", root + balance, {}],
                ["balanceAssignment.createBalanceAssignment", "POST", root + balance, { policyId: absentId, userIds: [ids.member], balance: 1, note: "zz" }, { note: "a policy that does not exist" }],
                ["balanceAssignment.updateBalanceAssignment", "PUT", root + oneBalance, {}, none],
                ["balanceAssignment.deleteBalanceAssignment", "DELETE", root + oneBalance, { note: "zz" }, none],
            ]) await compare(role, name, method, url, body, more);
        }
    }

    try {
        await { all: allCases, expenses: expenseCases, closed: closedCases }[values.part]();
    } finally {
        const order = ["sharedReports", "webhooks", "fields", "entries", "tags", "projects"];
        for (const record of made.toSorted((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
            await remove(record).catch((error) => leftBehind.push(record.kind + " " + error.message));
        }
        if (made.length) {
            for (const tail of ["/projects?name=" + mark, "/projects?archived=true&name=" + mark, "/tags?name=" + mark, "/custom-fields?name=" + mark]) {
                const { data } = await send(byKey("owner"), "GET", root + tail);
                if (!Array.isArray(data) || data.length) leftBehind.push(tail.replace(mark, "<mark>") + " " + (data?.length ?? "unread"));
            }
            const { data: hooks } = await send(byKey("owner"), "GET", root + "/webhooks");
            if (hooks?.webhooks?.some(({ name }) => name.startsWith("zz-closed-")) ?? true) leftBehind.push("webhooks");
            for (const [who, id] of [...Object.entries(ids), ["add-on user", claims.user]]) {
                const { status, data } = await send(byKey("owner"), "GET", root + "/user/" + id + "/time-entries?description=" + mark);
                if (status === 200 ? data.length : who !== "add-on user") leftBehind.push("entries of the " + who + " " + (data?.length ?? status));
            }
        }
        console.info("records made", made.length, "left behind", JSON.stringify(leftBehind), "requests", sent);
    }
    const after = await send(byKey("owner"), "GET", root);
    if (!isDeepStrictEqual(settingsOf(after.data), settingsOf(before.data))) throw new Error("The workspace settings changed during the run; discard it");
    const run = { description: "Who a request with an add-on token acts as on developer.clockify.me. `exchange`: the route that turns the installation " +
        "token into the user token of one person. `comparisons`: the same request with a person's API key and with that person's user token, one directly " +
        "after the other; `equal` compares status and whole body before the redaction, apart from the order of a list and the ID and name of a record that each request made. " +
        "`installation`: the installation token on operations that mean the caller. " + (values.part === "closed" ? "The operations are those that no installation token reaches; " +
        "a comparison without `apiKey` was sent only with the user token. " : "") + "The add-on declares every scope. IDs are ordinals (`people` names them); " +
        "text is masked; a list keeps its length and two rows. No token is kept.",
    environment: "developer", recordedAt: new Date().toISOString(), producer: "scripts/live/addon-user-token-probe.mjs",
    context: { plan, tokenType: "addon", workspaceSettings: settingsOf({ featureSubscriptionType: plan, workspaceSettings: clean(before.data.workspaceSettings) }).settings },
    people, requests: sent, cleanup: { made: made.length, leftBehind }, exchange, comparisons, installation: installed };
    const holds = (text) => personal.some((item) => typeof item === "string" && item.length > 3 && text.includes(item));
    const masked = JSON.parse(JSON.stringify(run), (key, value) => {
        if (typeof value !== "string" || !holds(value)) return value;
        console.info("masked", key);
        return "<removed>";
    });
    writeFileSync(values.out, evidenceText(masked, [...secrets, ...personal.filter((item) => item?.length > 3)]), { flag: "wx" });
}

if (import.meta.url === `file://${process.argv[1]}`) {
    await main().catch((error) => {
        console.error(String(error?.message).replace(identifiers, "<id>"));
        process.exitCode = 1;
    });
}
