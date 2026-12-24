import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Socket } from "node:net";
import { json } from "node:stream/consumers";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { decodeWebhookPayload } from "@apet97/clockify115-sdk/webhook-codecs";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { workspaceProfile } from "@apet97/clockify115-sdk/workspace-profile";
import scopeRecording from "../../spec/evidence/recordings/addon-scopes.json" with { type: "json" };
import scopeMap from "../../spec/surface/addon-scopes.json" with { type: "json" };
import { emulateAddon } from "../addon.mjs";
import { createClockifyEmulator } from "../emulator.mjs";

const key = "example.clock";
const lifecycle = [
    { type: "INSTALLED", path: "/install" }, { type: "STATUS_CHANGED", path: "/status" },
    { type: "SETTINGS_UPDATED", path: "/settings" }, { type: "DELETED", path: "/uninstall" },
];
const webhooks = [{ event: "NEW_TAG", path: "/tag" }, { event: "TAG_UPDATED", path: "/tag" }];
const manifest = { key, baseUrl: "https://example.invalid/addon/", lifecycle, webhooks,
    components: [{ path: "/viewer?tab=list" }], scopes: ["TAG_READ", "TAG_WRITE", "USER_READ", "WORKSPACE_READ"] };
const fields = ["addonId", "exp", "iat", "iss", "jti", "sub", "type", "workspaceId"];
const services = ["backendUrl", "reportsUrl", "ptoUrl", "screenshotsUrl", "locationsUrl"];
const fromBase64 = input => JSON.parse(Buffer.from(input, "base64url").toString());
const auth = token => ({ "X-Addon-Token": token });
const write = (body, method = "POST") => ({ method, body: JSON.stringify(body) });
const traceparent = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const root = local => "/workspaces/" + local.workspaceId;
const call = (local, path, init = {}) => local.fetch(local.backendUrl + root(local) + path, { headers: auth(local.authToken), ...init });

function capture(options = {}) {
    const requests = [];
    const local = emulateAddon({ manifest, handler(request) {
        requests.push(request);
        return new Response(null, { status: 202 });
    }, ...options });
    return { local, requests };
}

function claims(local, token) {
    const [header, body, signature] = token.split(".");
    assert.deepEqual(fromBase64(header), { alg: "RS256", typ: "JWT" });
    const signed = payload => verify("RSA-SHA256", Buffer.from(header + "." + payload),
        local.publicKeyPem, Buffer.from(signature, "base64url"));
    assert.ok(signed(body));
    const value = fromBase64(body);
    const tampered = Buffer.from(JSON.stringify({ ...value, workspaceId: "other" })).toString("base64url");
    assert.equal(signed(tampered), false);
    assert.equal(value.sub, key);
    assert.equal(value.iss, "clockify");
    assert.equal(value.type, "addon");
    assert.equal(value.workspaceId, local.workspaceId);
    assert.equal(value.addonId, local.addonId);
    assert.ok(value.jti && Number.isSafeInteger(value.iat) && value.exp > value.iat);
    return value;
}

function checkCredential(local, token, viewer = local.userId) {
    const value = claims(local, token);
    // A component token names the viewer; the installation token names the add-on's own user.
    assert.equal(value.user, value.workspaceRole ? viewer : local.addonUserId);
    assert.notEqual(local.addonUserId, local.userId);
    for (const service of services) assert.ok(URL.canParse(value[service]));
    // As the official document shows and developer.clockify.me signs them: without the version.
    assert.equal(value.backendUrl, local.backendUrl.replace(/\/v1$/, ""));
    assert.equal(value.reportsUrl, local.reportsUrl.replace(/\/v1$/, ""));
    assert.equal(value.ptoUrl, local.ptoUrl);
    return value;
}

test("each lifecycle signature is RS256, has no service claims and rejects a changed workspace", async () => {
    const { local, requests } = capture({ workspaceId: "workspace", addonId: "addon" });
    assert.match(local.publicKeyPem, /^-----BEGIN PUBLIC KEY-----/);
    assert.equal(createPublicKey(local.publicKeyPem).asymmetricKeyDetails.modulusLength, 2048);
    const settings = [{ id: "rate", name: "Rate", value: 0 }];
    const ids = { workspaceId: local.workspaceId, addonId: local.addonId };
    const original = local.authToken;
    const expected = [{ asUser: local.userId, apiUrl: local.backendUrl.replace(/\/v1$/, ""), addonUserId: local.addonUserId },
        { status: "INACTIVE" }, { settings }, { asUser: local.userId }];
    const signatures = new Set();
    for (const [index, { type, path }] of lifecycle.entries()) {
        assert.equal((await local.sendLifecycle(type, expected[index])).status, 202);
        const request = requests[index];
        assert.equal(request.method, "POST");
        assert.equal(new URL(request.url).pathname, "/addon" + path);
        const signature = request.headers.get("x-addon-lifecycle-token");
        assert.deepEqual([...request.headers.keys()], ["content-type", "traceparent", "user-agent", "x-addon-lifecycle-token"]);
        assert.match(request.headers.get("traceparent"), traceparent);
        assert.equal(request.headers.get("user-agent"), "Apache-HttpClient/5.6.2 (Java/21.0.13.1)");
        assert.deepEqual(Object.keys(claims(local, signature)).sort(), fields);
        signatures.add(signature);
        const { authToken, webhooks, ...payload } = await request.json();
        assert.deepEqual(payload, { ...ids, ...expected[index] });
        if (type === "INSTALLED") {
            assert.equal(authToken, original);
            assert.notEqual(authToken, signature);
            assert.deepEqual(Object.keys(checkCredential(local, authToken)).sort(), [...fields, ...services, "user"].sort());
            assert.equal(webhooks.length, 1);
            assert.equal(webhooks[0].path, "/tag");
            assert.equal(webhooks[0].webhookType, "ADDON");
            claims(local, webhooks[0].authToken);
        } else assert.equal(authToken ?? webhooks, undefined);
    }
    assert.equal(signatures.size, lifecycle.length);
    assert.equal((await call(local, "/tags")).status, 401);
    await local.sendLifecycle("INSTALLED");
    assert.notEqual(local.authToken, original);
    assert.equal((await call(local, "/tags")).status, 200);
});

test("a viewer and installation reach HTTPS Clockify services without a socket or ambient fetch", async t => {
    const network = () => { throw new Error("Unexpected network call."); };
    const outbound = t.mock.method(globalThis, "fetch", network);
    const connect = t.mock.method(Socket.prototype, "connect", network);
    const { local, requests } = capture();
    const options = { theme: "DARK", language: "DE", timezone: "Europe/Belgrade" };
    assert.equal((await local.sendComponent(undefined, options)).status, 202);
    const request = requests[0];
    assert.equal(request.method, "GET");
    const url = new URL(request.url);
    assert.equal(url.pathname, "/addon/viewer");
    assert.equal(url.searchParams.get("tab"), "list");
    const [token] = url.searchParams.getAll("auth_token");
    const viewer = checkCredential(local, token);
    assert.equal(viewer.workspaceRole, "OWNER");
    for (const [name, value] of Object.entries(options)) assert.equal(viewer[name], value);
    const headers = auth(token);
    const backends = ["api", "developer", "euc1", "use2", "euw2", "apse2"];
    for (const host of backends) {
        const response = await local.fetch(new Request(`https://${host}.clockify.me/api/v1/user`, { headers }));
        assert.equal((await response.json()).id, local.userId);
    }
    const reports = [local.reportsUrl, "https://developer.clockify.me/report/v1", "https://euc1.clockify.me/report/v1"];
    for (const base of reports) {
        const response = await local.fetch(base + root(local) + "/reports/summary", { headers: auth(local.authToken), ...write({}) });
        assert.equal(response.status, 401);
        assert.match((await response.json()).message, /REPORTS_READ/);
    }
    // The global reports host has the reports at /v1 only (spec/surface/service-routing-matrix.json).
    const elsewhere = await local.fetch("https://reports.api.clockify.me/report/v1" + root(local) + "/reports/summary", { headers: auth(local.authToken), ...write({}) });
    assert.equal(elsewhere.status, 501);
    await local.sendLifecycle("INSTALLED");
    await call(local, "/tags", write({ name: "Offline" }));
    assert.equal(requests.at(-1).headers.get("clockify-webhook-event-type"), "NEW_TAG");
    await assert.rejects(local.fetch("https://other.invalid/api/v1/user"), /Clockify HTTPS/);
    assert.equal(outbound.mock.callCount(), 0);
    assert.equal(connect.mock.callCount(), 0);
});

test("admin and combined viewer roles cannot bypass add-on scopes or consume faults on refused requests", async () => {
    for (const role of ["admin", "team_manager+project_manager"]) {
        const { local, requests } = capture({ role, manifest: { ...manifest, scopes: ["TAG_READ"] } });
        await local.sendComponent();
        const token = new URL(requests[0].url).searchParams.get("auth_token");
        assert.equal(checkCredential(local, token).workspaceRole, role === "admin" ? "ADMIN" : "REGULAR_USER");
        const tags = (init = {}) => call(local, "/tags", { headers: auth(token), ...init });
        local.inject({ kind: "clockify-429", remaining: 1 });
        // Clockify's 401 was recorded for the installation token only, so a user token gets the twin's 501.
        const refused = await tags(write({ name: "Missing scope" }));
        assert.equal(refused.status, 501);
        assert.match((await refused.json()).message, /TAG_WRITE/);
        assert.equal((await tags()).status, 429);
        assert.equal((await tags()).status, 200);
        const log = local.requests.at(-1);
        assert.equal(log.role, role);
        if (role === "admin") assert.match(log.httpSource, /#rows\/\d+$/);
    }
});

test("a fault aimed at a caller skips the other caller's requests", async () => {
    const { local } = capture();
    const addonTags = () => call(local, "/tags");
    const userTags = () => local.fetch(local.backendUrl + root(local) + "/tags", { headers: { "X-Api-Key": "local" } });
    local.inject({ kind: "clockify-429", caller: "addon", remaining: 1 });
    assert.equal((await userTags()).status, 200);
    const limited = await addonTags();
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("X-Clockify-Emulator-Fault"), "clockify-429");
    assert.equal((await addonTags()).status, 200);
    local.inject({ kind: "expired-token", caller: "user", remaining: 1 });
    assert.equal((await addonTags()).status, 200);
    assert.equal((await userTags()).status, 401);
    local.inject({ kind: "server-error", remaining: 1 });
    assert.equal((await userTags()).status, 500);
    assert.throws(() => local.inject({ kind: "proxy-429", caller: "someone", remaining: 1 }), /caller/);
});

test("clearFaults drops only the queued faults that match", async () => {
    const { local } = capture();
    local.inject({ kind: "clockify-429", caller: "addon", remaining: 2 });
    local.inject({ kind: "server-error", caller: "addon", remaining: 1 });
    assert.equal(local.clearFaults(fault => fault.kind === "clockify-429"), 1);
    assert.equal((await call(local, "/tags")).status, 500);
    assert.equal((await call(local, "/tags")).status, 200);
    local.inject({ kind: "proxy-429", remaining: 1 });
    assert.equal(local.clearFaults(), 1);
    assert.equal((await call(local, "/tags")).status, 200);
});

test("component actions send the add-on origin, views omit it as a browser does, and each request has a fresh header token", async () => {
    const { local, requests } = capture({ role: "admin" });
    const origin = new URL(manifest.baseUrl).origin;
    const body = { page: 2, items: ["one"] };
    const preferences = { theme: "DARK", language: "DE", timezone: "Europe/Belgrade" };
    const defaults = { theme: "DEFAULT", language: "EN", timezone: undefined, workspaceRole: "ADMIN" };
    await local.sendFromComponent("/actions/save", { method: "POST", body, role: "member", ...preferences });
    await local.sendFromComponent("actions/save", { method: "POST" });
    await local.sendFromComponent("/views/current");
    assert.deepEqual(requests.map(request => request.method), ["POST", "POST", "GET"]);
    assert.deepEqual(await requests[0].json(), body);
    assert.equal(await requests[1].text(), "{}");
    assert.equal(requests[2].body, null);
    const expected = [{ ...preferences, workspaceRole: "REGULAR_USER" }, defaults, defaults];
    const tokens = new Set();
    for (const [index, request] of requests.entries()) {
        assert.equal(request.url, manifest.baseUrl + (index < 2 ? "actions/save" : "views/current"));
        assert.equal(request.redirect, "error");
        assert.equal(request.headers.get("origin"), index < 2 ? origin : null);
        assert.equal(request.headers.get("sec-fetch-site"), "same-origin");
        assert.equal(request.headers.get("content-type"), index < 2 ? "application/json" : null);
        const token = request.headers.get("x-addon-token");
        const viewer = checkCredential(local, token, index === 0 ? local.asRole("member").userId : local.userId);
        for (const [name, value] of Object.entries(expected[index])) assert.equal(viewer[name], value);
        assert.equal((await call(local, "/tags", { headers: auth(token) })).status, 200);
        tokens.add(token);
    }
    assert.equal(tokens.size, 3);
    assert.equal(Object.hasOwn(fromBase64(requests[2].headers.get("x-addon-token").split(".")[1]), "timezone"), false);
});

test("a viewer role applies to one token and invalid component requests fail before dispatch", async () => {
    const { local, requests } = capture();
    const roles = ["owner", "admin", "team_manager", "project_manager", "member", "team_manager+project_manager"];
    for (const role of [...roles, undefined]) await local.sendComponent(undefined, { role });
    const claimed = requests.map((request, index) => checkCredential(local, new URL(request.url).searchParams.get("auth_token"),
        local.asRole(roles[index] ?? "owner").userId));
    assert.deepEqual(claimed.map(viewer => viewer.workspaceRole), [
        "OWNER", "ADMIN", "REGULAR_USER", "REGULAR_USER", "REGULAR_USER", "REGULAR_USER", "OWNER",
    ]);
    const refused = [{ body: {} }, { method: "GET", body: null }, { method: "PUT" }, { method: "post" }, { role: "ADMIN" }];
    for (const options of refused) assert.throws(() => local.sendFromComponent("/actions/save", options), TypeError);
    assert.throws(() => local.sendFromComponent(), /add-on path/);
    assert.throws(() => local.sendComponent(undefined, { role: "viewer" }), /Unknown emulator role/);
    assert.equal(requests.length, roles.length + 1);
});

test("a viewer can be another roster member, and a stranger is refused before dispatch", async () => {
    const { local, requests } = capture();
    const other = local.state.users.find(user => user.id !== local.userId);
    await local.sendFromComponent("/actions/save", { method: "POST", user: other.id, role: "member" });
    await local.sendComponent(undefined, { user: other.id });
    await local.sendComponent();
    const viewers = requests.map((request, index) => claims(local, index === 0
        ? request.headers.get("x-addon-token")
        : new URL(request.url).searchParams.get("auth_token")));
    assert.deepEqual(viewers.map(viewer => viewer.user), [other.id, other.id, local.userId]);
    assert.equal(viewers[0].workspaceRole, "REGULAR_USER");
    assert.throws(() => local.sendComponent(undefined, { user: "0000000000000000000fffff" }), /not a workspace member/);
    assert.equal(requests.length, 3);
});

test("global, regional and developer credentials select the documented service paths", async () => {
    const cases = [[{}, "api", "https://reports.api.clockify.me"], [{ region: "eu" }, "euc1"],
        [{ region: "use2" }, "use2"], [{ developer: true }, "developer"]];
    for (const [options, host, reportsUrl] of cases) {
        const { local } = capture(options);
        const api = "https://" + host + ".clockify.me";
        const credential = checkCredential(local, local.authToken);
        // Service URLs carry no /v1: measured on developer.clockify.me (spec/evidence/recordings/addon-token.json), and in
        // the claims that Clockify documents for the global region.
        assert.equal(credential.backendUrl, api + "/api");
        assert.equal(credential.reportsUrl, reportsUrl ?? api + "/report");
        assert.equal((await call(local, "")).status, 200);
    }
});

test("a loopback service origin signs local service URLs that fetch serves without a socket", async () => {
    const origin = "http://127.0.0.1:4173";
    const { local, requests } = capture({ serviceOrigin: origin });
    for (const token of [local.authToken, (await local.sendComponent(), new URL(requests[0].url).searchParams.get("auth_token"))]) {
        const credential = checkCredential(local, token);
        assert.deepEqual([credential.backendUrl, credential.reportsUrl, credential.ptoUrl],
            [origin + "/api", origin + "/report", origin + "/pto"]);
    }
    assert.equal(local.jwksUrl, origin + "/.well-known/jwks.json");
    assert.equal((await call(local, "")).status, 200);
    await assert.rejects(local.listen(), /serviceOrigin/);
    for (const serviceOrigin of ["https://127.0.0.1:4173", "http://example.com", origin + "/", origin + "/api", "local"]) {
        assert.throws(() => emulateAddon({ manifest, serviceOrigin }), /loopback/);
    }
    for (const extra of [{ region: "eu" }, { developer: true }]) {
        assert.throws(() => emulateAddon({ manifest, serviceOrigin: origin, ...extra }), /serviceOrigin or a region/);
    }
});

test("the reports service refuses the shared reports to the installation token, and lists them to a user token", async () => {
    // Recorded: addon-scopes.json (installation token with the scope) and addon-user-tokens.json (user token).
    const { local, requests } = capture({ manifest: { key, scopes: ["REPORTS_READ", "REPORTS_WRITE"] }, region: "au" });
    const reports = local.reportsUrl + root(local) + "/shared-reports";
    for (const init of [{}, write({})]) {
        const refused = await local.fetch(reports, { headers: auth(local.authToken), ...init });
        assert.equal(refused.status, 403);
        assert.deepEqual(await refused.json(), { code: 403, message: "You don't have a permission for that action" });
    }
    await local.sendComponent();
    const result = await local.fetch(reports, { headers: auth(new URL(requests[0].url).searchParams.get("auth_token")) });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { count: 0, reports: [] });
});

test("an add-on token with REPORTS_READ reads a detailed report computed from the local entries", async () => {
    const local = emulateAddon({ manifest: { key, scopes: ["REPORTS_READ"] }, rateLimit: false });
    const body = { dateRangeStart: "2026-12-15T00:00:00Z", dateRangeEnd: "2026-12-15T23:59:59.999Z", timeZone: "UTC",
        amountShown: "HIDE_AMOUNT", detailedFilter: { page: 1, pageSize: 50 } };
    const result = await local.fetch(local.reportsUrl + root(local) + "/reports/detailed", { headers: auth(local.authToken), ...write(body) });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("Last-Page"), "true");
    const { totals: [total], timeentries } = await result.json();
    const { own, other } = local.fixtures.entries;
    assert.deepEqual(timeentries.map((row) => [row._id, row.timeInterval.duration, row.tagIds]), [[other.id, 3600, []], [own.id, 3600, []]]);
    assert.deepEqual([total.totalTime, total.entriesCount, total.amounts], [7200, 2, []]);
});

test("an installation reads a never-stored or a deleted entry or expense as the recorded 400", async () => {
    const local = emulateAddon({ manifest: { key, scopes: ["TIME_ENTRY_READ", "TIME_ENTRY_WRITE", "EXPENSE_READ", "EXPENSE_WRITE"] } });
    const expense = new globalThis.FormData();
    for (const [name, value] of Object.entries({ amount: 1, billable: false, userId: local.userId,
        categoryId: local.state.expenseCategories[0].id, date: "2026-12-16T11:50:00Z", notes: "Removed" })) expense.append(name, value);
    const entry = write({ start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z", description: "Removed" });
    for (const [base, init, deleted] of [["/time-entries", entry, 204], ["/expenses", { method: "POST", body: expense }, 200]]) {
        const absent = await call(local, base + "/64b7f0c0000000000000dead");
        assert.equal(absent.status, 400, base);
        assert.equal((await absent.json()).code, 501, base);
        const path = base + "/" + (await (await call(local, base, init)).json()).id;
        assert.equal((await call(local, path)).status, 200, base);
        assert.equal((await call(local, path, { method: "DELETE" })).status, deleted, base);
        const removed = await call(local, path);
        // Every role read its deleted record as one that never was (entry-rules-2026-12-22.json, get.missing; money-expenses.json).
        assert.equal(removed.status, 400, base);
        assert.match((await removed.json()).message, /doesn't belong to Workspace/, base);
        // The owner's own read of an ID that names no record answers the measured 400 too (unknown-ids.json).
        const plain = await local.fetch(local.backendUrl + root(local) + base + "/64b7f0c0000000000000dead");
        assert.equal(plain.status, 400, base);
    }
});

test("every recorded add-on read of a missing ID answers 400 with code 501 once its scope check passes", async () => {
    const recorded = scopeRecording.answers.filter(({ method, granted }) => method === "GET" &&
        granted?.status === 400 && granted.code === "501");
    assert.equal(recorded.length, 12);
    const granted = emulateAddon({ manifest: { key, scopes: recorded.map(({ finding }) => finding.scope) } });
    const bare = emulateAddon({ manifest: { key } });
    // The recording keeps no query. Its code 501 shows that the period was sent: without one Clockify answers 3001 (live-capacity.json row 57).
    const needed = { "invoices.export": "?userLocale=en-US", "scheduling.listOnProject": "?start=2026-12-01T00:00:00Z&end=2026-12-31T23:59:59Z" };
    for (const { operation, path } of recorded) {
        const read = local => local.fetch(local.backendUrl + path.replace("{workspaceId}", local.workspaceId)
            .replace(/\{\w+\}/g, "64b7f0c0000000000000dead") + (needed[operation] ?? ""), { headers: auth(local.authToken) });
        assert.equal((await read(bare)).status, 401, operation);
        const answer = await read(granted);
        assert.equal(answer.status, 400, operation);
        assert.equal((await answer.json()).code, 501, operation);
    }
});

test("the installation token gets the recorded answer on each operation that is closed to add-ons: a wrong body first, then the add-on", async () => {
    const { answers, scopes } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/addon-scopes-partial.json", import.meta.url)));
    const status = new Map(scopeMap.operations.map(({ operation, addonScope }) => [operation, addonScope.status]));
    const rows = answers.filter(({ operation }) => status.get(operation) === "unreachable");
    assert.deepEqual([rows.length, rows.filter(({ partial }) => partial.status === 400).length], [22, 11]);
    // Two wrong fields have two sentences, and Clockify names either of them to one role (live-settings-time-off.json row 130, write-errors-timeoff.json rows 38 and 39).
    const either = ["balanceAssignment.createBalanceAssignment", "webhooks.update"];
    for (const decisions of ["model", "recorded"]) {
        const local = emulateAddon({ manifest: { key, scopes }, plan: "ENTERPRISE", rateLimit: false, decisions }), before = structuredClone(local.state);
        for (const { operation, method, path, partial } of rows) {
            const url = local.backendUrl + path.replace("{workspaceId}", local.workspaceId).replace(/\{\w+\}/g, "64b7f0c0000000000000dead");
            const response = await local.fetch(url, { method, headers: auth(local.authToken), body: ["POST", "PUT", "PATCH"].includes(method) ? "{}" : undefined });
            const { code, message } = await response.json();
            assert.deepEqual([response.status, code], [partial.status, partial.code], operation);
            if (!either.includes(operation)) assert.equal(message, partial.message, operation);
        }
        assert.deepEqual(local.state, before);
        // The add-on without scopes got one answer on all of them (docs/api-behavior.md, "Scope refusals").
        const bare = emulateAddon({ manifest: { key }, plan: "ENTERPRISE", rateLimit: false, decisions });
        for (const { operation, method, path } of rows) {
            const response = await bare.fetch(bare.backendUrl + path.replace("{workspaceId}", bare.workspaceId).replace(/\{\w+\}/g, "64b7f0c0000000000000dead"), { method, headers: auth(bare.authToken) });
            assert.deepEqual([response.status, await response.json()], [401, { code: 401, message: "API is not accessible." }], operation);
        }
    }
});

test("new limited users are closed to add-ons with a whole body too, and a list without names is not answered", async () => {
    const seen = [], local = emulateAddon({ manifest: { key, scopes: ["WORKSPACE_WRITE"], components: [{ path: "/page" }] }, rateLimit: false,
        handler: request => { seen.push(new URL(request.url).searchParams.get("auth_token")); return new Response(""); } });
    await local.sendComponent("/page", { role: "owner" });
    for (const token of [local.authToken, seen[0]]) {
        const send = async body => {
            const response = await local.fetch(local.backendUrl + root(local) + "/limited-users", { method: "POST", headers: auth(token), body: JSON.stringify(body) });
            return [response.status, await response.json()];
        };
        assert.deepEqual(await send({ users: [{ name: "Kiosk person" }] }), [401, { code: 401, message: "API is not accessible." }]);
        assert.deepEqual((await send({ users: [] }))[0], 400);
        const [status, { parameter }] = await send({ users: [{ name: 5 }] });
        assert.deepEqual([status, parameter], [501, "body.users"]);
    }
});

test("all catalog operations enforce their recorded scope status before body decoding or mutation", async () => {
    const local = emulateAddon({ manifest: { key }, rateLimit: false });
    const before = structuredClone(local.state);
    for (const { operation, method, path, service, addonScope } of scopeMap.operations) {
        const route = path.replace("{workspaceId}", local.workspaceId).replace(/\{\w+\}/g, "local-id");
        const result = await local.fetch(route, { method, headers: auth(local.authToken) });
        if (addonScope.status === "unreachable") {
            // The test above has the answers to a body. No recording shows most of these writes without one.
            assert.ok([400, 401, 501].includes(result.status), operation);
        } else if (addonScope.status === "unverified") {
            assert.notEqual(result.status, 401, operation);
            assert.equal(result.status, (await local.fetch(route, { method })).status, operation);
        } else {
            assert.equal(result.status, 401, operation);
            // The recorded sentence is in quotation marks, except on the reports service (addon-scopes.json).
            const sentence = `Addon with id ${local.addonId} does not have permission ${addonScope.scope}.`;
            const message = service === "reports" ? sentence : JSON.stringify(sentence);
            assert.deepEqual(await result.json(), { code: 401, message }, operation);
        }
    }
    assert.deepEqual(local.state, before);
});

test("unknown, altered, expired, lifecycle and webhook tokens are distinct from scope failures", async () => {
    const { local, requests } = capture({ tokenTtlSeconds: 60 });
    await local.sendLifecycle("INSTALLED");
    const signature = requests[0].headers.get("x-addon-lifecycle-token");
    const installation = await requests[0].json();
    const foreign = emulateAddon({ manifest, addonId: local.addonId });
    const invalid = ["", "unknown", local.authToken + "x", foreign.authToken, signature, installation.webhooks[0].authToken];
    const badToken = async token => {
        const result = await call(local, "/tags", { headers: auth(token) });
        assert.equal(result.status, 401);
        assert.equal((await result.json()).code, 4017);
    };
    for (const token of invalid) await badToken(token);
    assert.equal((await call(local, "/tags")).status, 200);
    const unreachable = await local.fetch("/workspaces", { headers: auth(local.authToken) });
    assert.equal(unreachable.status, 401);
    assert.equal((await unreachable.json()).message, "API is not accessible.");
    await local.advance(60_000);
    await badToken(local.authToken);
    assert.equal((await local.fetch(root(local) + "/tags")).status, 200);
    assert.doesNotMatch(JSON.stringify(local.requests), /auth_token|eyJ/);
});

test("the token of a webhook does not expire: a receiver that checks it accepts an event 31 minutes after the installation", async () => {
    const seen = [], local = emulateAddon({ manifest, handler(request) {
        // The emulator signs with the real clock plus what `advance` added, and its own clock starts at a fixed time.
        const now = Date.now() + local.now() - began, token = request.headers.get("clockify-signature");
        seen.push(request.url);
        return new Response(null, { status: token && claims(local, token).exp * 1_000 <= now ? 401 : 204 });
    } }), began = local.now();
    await local.sendLifecycle("INSTALLED");
    await local.advance(31 * 60_000);
    assert.equal((await local.sendWebhook("NEW_TAG", { name: "Backlog" })).status, 204);
    // The token of a component does end: 30 minutes after the page was opened.
    await local.sendComponent();
    const component = claims(local, new URL(seen.at(-1)).searchParams.get("auth_token"));
    assert.equal(component.exp - component.iat, 1_800);
});

test("the emulators of a process sign with one key pair, and one with its own pair signs as a stranger", async () => {
    const { local } = capture(), { local: second } = capture(), { local: stranger } = capture({ ownKeyPair: true });
    const keysOf = async emulator => (await (await emulator.fetch(emulator.jwksUrl)).json()).keys;
    assert.equal(second.publicKeyPem, local.publicKeyPem);
    assert.deepEqual(await keysOf(second), await keysOf(local));
    assert.notEqual(stranger.publicKeyPem, local.publicKeyPem);
    assert.notDeepEqual(await keysOf(stranger), await keysOf(local));
    // Each token holds with the key of its emulator; the stranger's does not hold with the shared one.
    const holds = (token, pem) => {
        const [header, body, signature] = token.split(".");
        return verify("RSA-SHA256", Buffer.from(header + "." + body), pem, Buffer.from(signature, "base64url"));
    };
    assert.equal(holds(second.authToken, local.publicKeyPem), true);
    assert.equal(holds(stranger.authToken, stranger.publicKeyPem), true);
    assert.equal(holds(stranger.authToken, local.publicKeyPem), false);
    // An emulator accepts only the tokens that it issued, also when the same key signed them.
    for (const { authToken } of [second, stranger]) {
        assert.equal((await call(local, "/tags", { headers: auth(authToken) })).status, 401);
    }
    assert.equal((await call(second, "/tags")).status, 200);
    assert.equal((await call(stranger, "/tags")).status, 200);
});

test("a committed event uses the installation's RS256 path token and can be replayed byte for byte", async () => {
    const { local, requests } = capture();
    await local.sendLifecycle("INSTALLED");
    const [hook] = (await requests[0].json()).webhooks;
    const result = await call(local, "/tags", write({ name: "Backlog" }));
    assert.equal(result.status, 201);
    const tag = await result.json();
    const [event] = local.events;
    assert.equal(event.status, "SUCCEEDED");
    const delivery = { idempotencyKey: event.attempts[0].id };
    await local.sendWebhook("NEW_TAG", tag, delivery);
    await local.sendWebhook("NEW_TAG", tag, delivery);
    assert.equal(requests.length, 4);
    const first = requests[1];
    for (const request of requests.slice(1)) {
        assert.equal(request.method, "POST");
        assert.equal(request.url, manifest.baseUrl + "tag");
        assert.deepEqual([...request.headers], [...first.headers]);
        assert.equal(request.headers.get("clockify-signature"), hook.authToken);
        assert.deepEqual([...request.headers.keys()], ["action-url", "clockify-signature", "clockify-webhook-event-type",
            "content-type", "idempotency-key", "traceparent", "user-agent"]);
        assert.equal(request.headers.get("action-url"), "https://developer.clockify.me/tracker");
        assert.match(request.headers.get("traceparent"), traceparent);
        assert.equal(request.headers.get("user-agent"), "Vert.x-WebClient/4.5.28");
        assert.equal(request.headers.get("clockify-webhook-event-type"), "NEW_TAG");
        assert.equal(request.headers.get("idempotency-key"), delivery.idempotencyKey);
        claims(local, request.headers.get("clockify-signature"));
        assert.equal(await request.text(), JSON.stringify(tag));
    }
    await call(local, "/tags/" + tag.id, write({ name: "Done" }, "PUT"));
    assert.equal(requests.at(-1).headers.get("clockify-webhook-event-type"), "TAG_UPDATED");
    await assert.rejects(local.sendWebhook("NEW_CLIENT", tag), /manifest webhook/);
});

test("an add-on receiver failure uses the emulator retry clock and preserves the committed payload", async () => {
    const calls = [];
    const local = emulateAddon({
        manifest: { key, scopes: ["TIME_ENTRY_WRITE"], webhooks: [{ event: "NEW_TIME_ENTRY", path: "/entries" }] },
        webhookRetryMs: [25],
        async handler(request) {
            calls.push(await request.json());
            return new Response(null, { status: calls.length === 1 ? 503 : 200 });
        },
    });
    const entry = await call(local, "/time-entries", write({
        start: "2026-12-01T08:00:00Z", end: "2026-12-01T08:01:00Z", description: "Test minute",
    }));
    assert.equal(entry.status, 201);
    const saved = await entry.json();
    assert.equal(saved.tagIds, null);
    const [delivered] = calls;
    assert.equal(calls.length, 1);
    assert.equal(delivered.id, saved.id);
    assert.equal(delivered.description, "Test minute");
    assert.ok(!("tagIds" in delivered) && !("taskId" in delivered));
    assert.deepEqual([delivered.project, delivered.task, delivered.tags], [null, null, []]);
    assert.ok(decodeWebhookPayload("NEW_TIME_ENTRY", delivered).ok);
    assert.equal(local.events[0].status, "RETRYING");
    assert.equal(local.events[0].dueAt, local.now() + 25);
    await local.advance(25);
    assert.equal(local.events[0].status, "SUCCEEDED");
    assert.equal(local.events[0].dueAt, undefined);
    assert.deepEqual(calls, [delivered, delivered]);
});

test("a task delivery names its workspace, as live task webhooks do", async () => {
    const calls = [];
    const local = emulateAddon({
        manifest: { key, scopes: ["PROJECT_WRITE", "TASK_WRITE"], webhooks: [{ event: "NEW_TASK", path: "/tasks" }] },
        async handler(request) {
            calls.push(await request.json());
            return new Response(null, { status: 200 });
        },
    });
    const project = await (await call(local, "/projects", write({ name: "Tasked", isPublic: true }))).json();
    const task = await call(local, "/projects/" + project.id + "/tasks", write({ name: "Live shape" }));
    assert.equal(task.status, 201);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].workspaceId, local.workspaceId);
    assert.ok(decodeWebhookPayload("NEW_TASK", calls[0], { workspaceId: local.workspaceId }).ok);
});

test("deleting an installation cancels its retry and preserves independent workspace deliveries", async () => {
    const workspaceId = "demo";
    const hook = { id: "existing", workspaceId, enabled: true, planEnabled: true, deliveryEnabled: true,
        webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [], authToken: "workspace" };
    const calls = [];
    const local = emulateAddon({
        manifest, workspaceId, seed: { webhooks: [hook] }, webhookRetryMs: [10],
        handler(request) {
            calls.push(new URL(request.url).pathname);
            return new Response(null, { status: request.headers.has("x-addon-lifecycle-token") ? 200 : 503 });
        },
        onWebhook(request) {
            calls.push(request.headers.get("clockify-signature"));
            return new Response();
        },
    });
    await call(local, "/tags", write({ name: "Before" }));
    assert.deepEqual(local.events.map(event => event.status), ["PENDING", "RETRYING"]);
    await local.sendLifecycle("DELETED");
    await local.sendLifecycle("INSTALLED");
    await local.advance(10);
    assert.deepEqual(calls, ["/addon/tag", "/addon/uninstall", "/addon/install", "workspace"]);
    assert.deepEqual(local.events.map(event => event.status), ["SUCCEEDED", "CANCELLED"]);
});

test("a project write fans out only to the registered paths and each path has its own token", async () => {
    const { local, requests } = capture({ manifest: { key, scopes: ["PROJECT_WRITE"], webhooks: [
        { event: "NEW_PROJECT", path: "/one" }, { event: "NEW_PROJECT", path: "/two" },
        { event: "NEW_TASK", path: "/other" },
    ] } });
    await local.sendLifecycle("INSTALLED");
    const { webhooks } = await requests[0].json();
    assert.notEqual(webhooks[0].authToken, webhooks[1].authToken);
    const created = await call(local, "/projects", write({ isPublic: true, name: "Support" }));
    assert.equal(created.status, 201);
    const project = await created.json();
    assert.equal(requests.length, 3);
    for (const [index, request] of requests.slice(1).entries()) {
        assert.equal(request.headers.get("clockify-signature"), webhooks[index].authToken);
        assert.equal(new URL(request.url).pathname, webhooks[index].path);
        // The delivery keeps every field of the reply and adds the ones recorded on live NEW_PROJECT deliveries. Its rate has no currency.
        const { memberships, ...delivered } = await request.json();
        const { memberships: replied, hourlyRate: { amount }, ...reply } = project;
        assert.deepEqual({ ...delivered, ...reply, hourlyRate: { amount } }, delivered);
        assert.deepEqual(memberships.map(row => row.userId), replied.map(row => row.userId));
        assert.equal(delivered.timeEstimate.type, "AUTO");
        assert.deepEqual(memberships[0].membershipTypeOrDefault, "PROJECT");
    }
    await assert.rejects(local.sendWebhook("NEW_PROJECT", project), /path/);
    await local.sendWebhook("NEW_PROJECT", project, { path: "/two" });
    assert.equal(new URL(requests.at(-1).url).pathname, "/two");
});

test("read lag follows the next stored ID through exactly N detail reads", async () => {
    const local = createClockifyEmulator({ faults: [
        { kind: "not-visible", resource: "tags", remaining: 2 },
        { kind: "not-visible", resource: "clients", status: 400, remaining: 1 },
    ] });
    for (const [resource, status, count] of [["tags", 404, 2], ["clients", 400, 1]]) {
        const path = root(local) + "/" + resource;
        const { id } = await (await local.fetch(path, write({ name: "Created " + resource }))).json();
        assert.equal(local.state[resource].at(-1).id, id);
        assert.equal((await local.fetch(path)).status, 200);
        assert.equal((await local.fetch(path + "/" + local.state[resource][0].id)).status, 200);
        const read = () => local.fetch(path + "/" + id);
        for (let attempt = 0; attempt < count; attempt++) {
            const result = await read();
            assert.equal(result.status, status);
            if (status === 400) assert.deepEqual(await result.json(), { code: 501, message: "Client doesn't belong to Workspace" });
            else assert.equal(await result.text(), "");
        }
        assert.equal((await (await read()).json()).id, id);
    }
});

test("project and member rates read back stale while authoritative rates are current", async () => {
    const local = emulateAddon({ manifest: { key, scopes: ["PROJECT_READ", "PROJECT_WRITE"] } });
    const id = local.fixtures.projects.public.id;
    const path = "/projects/" + id;
    const member = path + "/users/" + local.userId;
    const read = async () => (await call(local, path)).json();
    const initial = await read();
    local.inject({ kind: "stale-rates", remaining: 2 });
    const save = async (url, body) => assert.equal((await call(local, url, write(body, "PUT"))).status, 200);
    await save(path, { name: initial.name, isPublic: true, hourlyRate: { amount: 9000 } });
    await save(member + "/cost-rate", { amount: 2400 });
    await save(member + "/hourly-rate", { amount: 7500, since: "2026-12-01T00:00:00Z" });
    const current = local.state.projects.find(row => row.id === id);
    assert.deepEqual(current.hourlyRate, { amount: 9000, currency: "USD" });
    assert.equal(current.memberships[0].costRate.amount, 2400);
    assert.equal(current.memberships[0].hourlyRate.amount, 7500);
    assert.equal((await call(local, "/projects/" + local.fixtures.projects.joined.id)).status, 200);
    assert.deepEqual(await read(), initial);
    assert.deepEqual(await read(), initial);
    assert.deepEqual(await read(), current);
    local.inject({ kind: "stale-rates", remaining: 1 });
    await save(member + "/hourly-rate", { amount: 3000 });
    assert.equal((await read()).memberships[0].hourlyRate.amount, 7500);
    assert.equal((await read()).memberships[0].hourlyRate.amount, 3000);
});

test("a new rate of a project, a member or a task reaches the entries that exist, with an add-on in the twin as without one", async () => {
    const options = { now: "2026-12-16T20:00:00Z", rateLimit: false, decisions: "model", plan: "ENTERPRISE", settings: { taskRateEnabled: true, isCostRateActive: true } };
    const scopes = ["PROJECT_WRITE", "TASK_WRITE", "TIME_ENTRY_READ", "TIME_ENTRY_WRITE"];
    /** The rates of two entries, from 10:00 and 15:00, after a new rate from 12:00 on and after one without a date, which counts from the start of the day. */
    async function rates(local, headers, level, field) {
        const send = async (method, path, body) => {
            const reply = await local.fetch("/workspaces/" + local.workspaceId + path, { method, headers, ...(body && { body: JSON.stringify(body) }) });
            assert.ok(reply.ok, method + " " + path + ": " + reply.status);
            return reply.json();
        };
        const projectId = local.fixtures.projects.public.id, project = "/projects/" + projectId, { id: taskId } = await send("POST", project + "/tasks", { name: "zz-step" }), entries = [];
        for (const hour of [10, 15]) entries.push(await send("POST", "/time-entries", { projectId, taskId, billable: true, start: "2026-12-16T" + hour + ":00:00Z", end: "2026-12-16T" + hour + ":30:00Z" }));
        const path = project + { project: "", member: "/users/" + local.userId, task: "/tasks/" + taskId }[level], kind = field === "costRate" ? "/cost-rate" : "/hourly-rate", shown = [];
        for (const rate of [{ amount: 7000, since: "2026-12-16T12:00:00Z" }, { amount: 9000 }]) {
            await (level === "project" ? send("PUT", path, { isPublic: true, billable: true, [field]: rate }) : send("PUT", path + kind, rate));
            for (const { id } of entries) shown.push((await send("GET", "/time-entries/" + id))[field]?.amount);
        }
        return shown;
    }
    for (const level of ["project", "member", "task"]) for (const field of ["hourlyRate", "costRate"]) {
        const alone = await rates(createClockifyEmulator(options), {}, level, field);
        // live-rates-on-entries.json rows 115 and 49. No recording has a task rate without a date.
        assert.deepEqual(alone, level === "task" ? [0, 7000, undefined, undefined] : [0, 7000, 9000, 9000], level + " " + field);
        for (const token of [false, true]) {
            const local = emulateAddon({ ...options, manifest: { key, scopes } });
            assert.deepEqual(await rates(local, token ? auth(local.authToken) : {}, level, field), alone, level + " " + field + (token ? " with the token of the add-on" : " with an API key"));
            await local.close();
        }
    }
});

test("a rate stays current on the entries after the fault that shows stale rates", async () => {
    const local = createClockifyEmulator({ now: "2026-12-16T20:00:00Z", faults: [{ kind: "stale-rates", remaining: 1 }] }), projectId = local.fixtures.projects.public.id;
    const send = async (path, init) => (await local.fetch(root(local) + path, init)).json();
    const { id } = await send("/time-entries", write({ projectId, billable: true, start: "2026-12-16T10:00:00Z", end: "2026-12-16T10:30:00Z" }));
    for (const amount of [9000, 2400]) {
        await send("/projects/" + projectId, write({ isPublic: true, billable: true, hourlyRate: { amount } }, "PUT"));
        assert.equal((await send("/time-entries/" + id)).hourlyRate.amount, amount);
    }
});

test("a member cannot see or consume the owner's previous hourly rate", async () => {
    const local = createClockifyEmulator({ faults: [{ kind: "stale-rates", remaining: 1 }] });
    const member = local.asUser(local.fixtures.otherUserId, { settings: local.settings });
    const path = root(local) + "/projects/" + local.fixtures.projects.public.id;
    const set = amount => local.fetch(path, write({ isPublic: true, hourlyRate: { amount } }, "PUT"));
    assert.equal((await set(9000)).status, 200);
    assert.equal((await local.fetch(path)).status, 200);
    local.inject({ kind: "stale-rates", remaining: 1 });
    assert.equal((await set(0)).status, 200);
    const projection = await member.fetch(path);
    assert.equal(projection.status, 200);
    assert.equal((await projection.json()).hourlyRate, null);
    assert.equal((await (await local.fetch(path)).json()).hourlyRate.amount, 9000);
    assert.equal((await (await local.fetch(path)).json()).hourlyRate.amount, 0);
    assert.equal((await set(2400)).status, 200);
});

test("an admin edits and sees current rates without consuming the owner's stale read", async () => {
    const local = createClockifyEmulator({ faults: [{ kind: "stale-rates", remaining: 1 }] });
    const id = local.fixtures.otherUserId;
    local.state.users.find(user => user.id === id).roles = [{ role: "WORKSPACE_ADMIN" }];
    const admin = local.asUser(id, { settings: local.settings });
    const path = root(local) + "/projects/" + local.fixtures.projects.public.id;
    const initial = await (await local.fetch(path)).json();
    assert.equal((await local.fetch(path, write({ isPublic: true, hourlyRate: { amount: 9000 } }, "PUT"))).status, 200);
    assert.equal((await (await admin.fetch(path)).json()).hourlyRate.amount, 9000);
    // An admin's project update stores the rate it sends: developer-walk-001-20261221210901542.json row 389.
    assert.equal((await admin.fetch(path, write({ isPublic: true, hourlyRate: { amount: 100 } }, "PUT"))).status, 200);
    assert.equal((await (await admin.fetch(path)).json()).hourlyRate.amount, 100);
    assert.deepEqual(await (await local.fetch(path)).json(), initial);
    assert.equal((await (await local.fetch(path)).json()).hourlyRate.amount, 100);
});

test("Clockify 429 with and without Retry-After and a proxy 429 all precede the write", async () => {
    const { local, requests } = capture();
    const send = () => call(local, "/tags", write({ name: "Accepted once" }));
    const before = local.state.tags.length;
    // The add-on quota refusal text comes from the behaviour model (rate.addon.message).
    const provider = { code: 429, message: "Too many requests" };
    const cases = [[{ kind: "clockify-429", retryAfter: 3 }, "3", provider], [{ kind: "clockify-429" }, null, provider],
        [{ kind: "proxy-429" }, null, { message: "Rate exceeded" }]];
    for (const [control, header, body] of cases) {
        local.inject({ ...control, operation: "tags.create", remaining: 1 });
        assert.equal((await call(local, "/tags")).status, 200);
        const result = await send();
        assert.equal(result.status, 429);
        assert.equal(result.headers.get("retry-after"), header);
        assert.deepEqual(await result.json(), body);
        assert.equal(local.state.tags.length, before);
        assert.equal(requests.length, 0);
    }
    assert.equal((await send()).status, 201);
    assert.equal(requests.length, 1);
});

test("a 5xx before storage leaves no trace in records or hooks, a 5xx or disconnect afterwards commits once", async () => {
    const { local, requests } = capture({ faults: [
        { kind: "before-write", status: 500, remaining: 1 }, { kind: "after-write", status: 502, remaining: 1 },
        { kind: "disconnect-after-write", remaining: 1 },
    ] });
    const send = name => call(local, "/tags", write({ name }));
    const start = local.state.tags.length;
    assert.equal((await call(local, "/tags", { headers: auth("invalid"), ...write({ name: "Blocked" }) })).status, 401);
    assert.equal((await send("Refused")).status, 500);
    assert.equal(local.state.tags.length, start);
    assert.equal(local.events.length, 0);
    assert.equal((await send("Stored")).status, 502);
    await assert.rejects(send("Also stored"), { code: "ECONNRESET" });
    assert.equal((await send("Success")).status, 201);
    const saved = local.state.tags.slice(start);
    assert.deepEqual(saved.map(row => row.name), ["Stored", "Also stored", "Success"]);
    assert.deepEqual(local.requests.map(request => request.status), [401, 500, 502, 0, 201]);
    assert.deepEqual(await Promise.all(requests.map(request => request.json())), saved);
});

test("repeat and skip affect only the selected page of a paged list", async () => {
    const local = createClockifyEmulator({ seed: { tags: [
        { name: "Second", archived: false }, { name: "Third", archived: false },
    ] } });
    const read = async page => {
        const result = await local.fetch(root(local) + "/tags?page-size=1&page=" + page);
        assert.equal(result.status, 200);
        return { last: result.headers.get("last-page"), rows: await result.json() };
    };
    local.inject({ kind: "repeat-page", operation: "tags.list", remaining: 1 });
    const first = await read(1);
    assert.equal(first.last, "false");
    assert.deepEqual(await read(2), first);
    const second = await read(2);
    assert.notDeepEqual(first, second);
    local.inject({ kind: "skip-page", page: 3, remaining: 1 });
    assert.deepEqual(await read(2), second);
    assert.deepEqual(await read(3), { last: "false", rows: [] });
    assert.equal((await read(3)).rows[0].name, "Third");
});

test("the loopback listener shares authentication, commits, delivery and a real socket close", async t => {
    const calls = [];
    const server = createServer(async (request, response) => {
        const body = request.method === "POST" ? await json(request) : undefined;
        calls.push({ path: request.url, headers: request.headers, body });
        if (request.url === "/local/redirect") response.writeHead(302, { location: "/never" });
        response.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const addonUrl = `http://127.0.0.1:${server.address().port}/local`;
    const local = emulateAddon({ manifest, addonUrl });
    t.after(() => local.close());
    const api = await local.listen();
    assert.equal(api, local.url);
    assert.match(api, /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
    await local.sendLifecycle("INSTALLED");
    const installed = calls[0];
    assert.equal(installed.path, "/local/install");
    checkCredential(local, installed.body.authToken);
    claims(local, installed.headers["x-addon-lifecycle-token"]);
    assert.equal(local.jwksUrl, new URL("/.well-known/jwks.json", api).href);
    const { keys } = await (await fetch(local.jwksUrl)).json();
    assert.deepEqual(await (await local.fetch(local.jwksUrl)).json(), { keys });
    assert.equal(keys.length, 1);
    assert.equal(keys[0].d, undefined);
    const publicKey = createPublicKey({ key: keys[0], format: "jwk" });
    const headers = auth(installed.body.authToken);
    const tags = api + root(local) + "/tags";
    const invalid = await fetch(tags, { headers: auth("wrong") });
    assert.equal(invalid.status, 401);
    assert.equal((await invalid.json()).code, 4017);
    assert.equal((await fetch(api + "/workspaces", { headers })).status, 401);
    const reports = await fetch(local.reportsUrl + root(local) + "/reports/summary", { headers, ...write({}) });
    assert.equal(reports.status, 401);
    assert.match((await reports.json()).message, /REPORTS_READ/);
    local.inject({ kind: "disconnect-after-write", remaining: 1 });
    await assert.rejects(fetch(tags, { headers, ...write({ name: "Saved" }) }), TypeError);
    assert.equal(calls[1].path, "/local/tag");
    assert.equal(calls[1].headers["clockify-signature"], installed.body.webhooks[0].authToken);
    assert.deepEqual(calls[1].body, local.state.tags.at(-1));
    const [header, payload, signature] = calls[1].headers["clockify-signature"].split(".");
    assert.ok(verify("RSA-SHA256", Buffer.from(header + "." + payload), publicKey, Buffer.from(signature, "base64url")));
    assert.ok(decodeWebhookPayload("NEW_TAG", calls[1].body).ok);
    assert.equal((await (await call(local, "/tags")).json()).at(-1).name, "Saved");
    await local.sendFromComponent("/action", { method: "POST", body: { save: true } });
    const action = calls.at(-1);
    assert.deepEqual([action.path, action.body], ["/local/action", { save: true }]);
    assert.equal(action.headers.origin, new URL(addonUrl).origin);
    assert.equal(action.headers["sec-fetch-site"], "same-origin");
    checkCredential(local, action.headers["x-addon-token"]);
    await assert.rejects(local.sendWebhook("NEW_TAG", {}, { path: "/redirect" }), /manifest webhook/);
    const redirect = emulateAddon({ addonUrl, manifest: { key, lifecycle: [{ type: "INSTALLED", path: "/redirect" }] } });
    await assert.rejects(redirect.sendLifecycle("INSTALLED"), TypeError);
    assert.equal(calls.at(-1).path, "/local/redirect");
});

test("invalid or unbounded controls and non-loopback destinations fail before dispatch", () => {
    const local = createClockifyEmulator();
    for (const remaining of [0, -1, 1.5, Infinity, 10_001]) {
        assert.throws(() => local.inject({ kind: "proxy-429", remaining }), RangeError);
    }
    for (const bad of [
        { kind: "other" }, { kind: "after-write", status: 400 }, { kind: "clockify-429", retryAfter: -1 },
        { kind: "not-visible", resource: "tags", status: 403 }, { kind: "not-visible", resource: "unknown" },
        { kind: "repeat-page", page: 1 }, { kind: "skip-page", page: 0 },
    ]) assert.throws(() => local.inject({ ...bad, remaining: 1 }));
    // A fault that names no operation of Clockify hits nothing, and one with a misspelt key hits every request.
    for (const [bad, text] of [
        [{ kind: "server-error", operation: "createTimeEntry" }, /Unknown operation "createTimeEntry"\. Use "timeEntries\.create"\./],
        [{ kind: "server-error", operation: "entries.create" }, /Unknown operation "entries\.create"\..*X-Clockify-Emulator-Operation/],
        [{ kind: "server-error", operations: "timeEntries.create" }, /no "operations".*operation/], [{ kind: "clockify-429", retryafter: 5 }, /no "retryafter".*retryAfter/],
        [{ kind: "stale-rates", operation: "projects.get" }, /no "operation"/], [{ kind: "server-eror" }, /Unknown fault kind "server-eror".*server-error/],
    ]) {
        assert.throws(() => local.inject({ ...bad, remaining: 1 }), text);
        assert.throws(() => createClockifyEmulator({ faults: [{ ...bad, remaining: 1 }] }), text);
    }
    assert.equal(local.clearFaults(), 0);
    assert.throws(() => createClockifyEmulator({ faults: new Array(101) }), RangeError);
    for (const addonUrl of ["https://example.invalid", "http://127.0.0.1.invalid", "http://user@localhost"]) {
        assert.throws(() => emulateAddon({ manifest, addonUrl }), /loopback/);
    }
    assert.throws(() => emulateAddon({ manifest, region: "unknown" }), /region/);
    assert.throws(() => emulateAddon({ manifest, tokenTtlSeconds: Infinity }), RangeError);
});

test("workspaceProfile reads the seeded user preferences without requesting memberships", async () => {
    const { local } = capture();
    const client = createClockifyClient({ baseUrl: local.backendUrl, fetch: local.fetch, maxRetries: 0,
        addonToken: local.authToken });
    const profile = await workspaceProfile(client, local.workspaceId);
    assert.equal(profile.timeZone, "UTC");
    assert.equal(profile.timeFormat, "HOUR24");
    assert.equal(profile.dateFormat, "DD/MM/YYYY");
    assert.deepEqual(profile.weekStart, { value: "MONDAY", source: "user" });
    assert.deepEqual(profile.locale, { value: "EN", source: "user" });
    const get = suffix => local.fetch(local.backendUrl + "/user?include-memberships=" + suffix, { headers: auth(local.authToken) });
    assert.deepEqual((await (await get("true")).json()).memberships, local.state.users[0].memberships);
    assert.deepEqual((await (await get("false")).json()).memberships, []);
    // Without a value the parameter counts as left out (live-empty-filters.json).
    const plain = await local.fetch(local.backendUrl + "/user", { headers: auth(local.authToken) });
    assert.deepEqual(await (await get("")).json(), await plain.json());
    for (const invalid of ["yes", "true&include-memberships=false", "true&other=1"]) {
        assert.equal((await get(invalid)).status, 501);
    }
});

test("a delayed settings or status response cannot restore deleted subscriptions", async () => {
    for (const [type, data] of [["SETTINGS_UPDATED", { settings: [] }], ["STATUS_CHANGED", { status: "ACTIVE" }]]) {
        const delayed = Promise.withResolvers();
        const local = emulateAddon({ manifest, handler(request) {
            return new URL(request.url).pathname === "/addon/uninstall" ? new Response() : delayed.promise;
        } });
        const pending = local.sendLifecycle(type, data);
        assert.ok((await local.sendLifecycle("DELETED")).ok);
        delayed.resolve(new Response());
        assert.ok((await pending).ok);
        assert.equal((await local.fetch(root(local) + "/tags", write({ name: "After deletion" }))).status, 201);
        assert.deepEqual(local.events, []);
    }
});

test("a reinstall after uninstall gets a new addonId and token for the same add-on user; the old token stays revoked", async () => {
    // Measured on developer.clockify.me on 2026-12-20 (spec/evidence/recordings/addon-token.json, reinstall).
    const bodies = [];
    const local = emulateAddon({ manifest, async handler(request) {
        if (new URL(request.url).pathname.endsWith("/install")) bodies.push(await request.json());
        return new Response();
    } });
    try {
        await local.sendLifecycle("INSTALLED");
        const first = { addonId: local.addonId, token: bodies[0].authToken };
        assert.ok((await local.sendLifecycle("DELETED")).ok);
        assert.equal((await call(local, "/tags", { headers: auth(first.token) })).status, 401);
        await local.sendLifecycle("INSTALLED");
        const second = bodies[1];
        assert.notEqual(local.addonId, first.addonId);
        assert.equal(second.addonId, local.addonId);
        assert.equal(second.addonUserId, bodies[0].addonUserId);
        const claims = fromBase64(second.authToken.split(".")[1]);
        assert.equal(claims.addonId, local.addonId);
        assert.equal(claims.user, local.addonUserId);
        assert.equal(claims.sub, fromBase64(first.token.split(".")[1]).sub);
        assert.equal((await call(local, "/tags", { headers: auth(first.token) })).status, 401);
        assert.equal((await call(local, "/tags", { headers: auth(second.authToken) })).status, 200);
    } finally {
        await local.close();
    }
});

test("dispatch aborts the handler and loopback fetch with TimeoutError before rejecting", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let signal;
    function handler(request) {
        signal = request.signal;
        return Promise.withResolvers().promise;
    }
    t.mock.method(globalThis, "fetch", async (_request, options) => {
        signal = options.signal;
        await once(signal, "abort");
        throw signal.reason;
    });
    for (const target of [{ handler }, { addonUrl: "http://localhost" }]) {
        const local = emulateAddon({ manifest, dispatchTimeoutMs: 20, ...target });
        const pending = local.sendLifecycle("INSTALLED");
        assert.equal(signal.aborted, false);
        t.mock.timers.tick(20);
        await assert.rejects(pending, { name: "TimeoutError" });
        assert.equal(signal.aborted, true);
        assert.equal(signal.reason?.name, "TimeoutError");
    }
});

test("a timeout names the request, the wait and the Retry-After of Clockify's last answer", async () => {
    const local = emulateAddon({ manifest, dispatchTimeoutMs: 20, async handler({ method }) {
        if (method === "POST") await call(local, "/tags");
        return Promise.withResolvers().promise;
    } });
    const failed = sent => sent.then(() => assert.fail("The add-on answered."), error => error);
    const page = await failed(local.sendComponent());
    assert.deepEqual([page.name, page.message], ["TimeoutError", "GET /addon/viewer did not answer in 0.02 s."]);
    local.inject({ kind: "clockify-429", retryAfter: 30, remaining: 1 });
    const action = await failed(local.sendFromComponent("/actions/save", { method: "POST", body: {} }));
    assert.equal(action.message, "POST /addon/actions/save did not answer in 0.02 s. The last answer of Clockify was 429 with Retry-After 30.");
    assert.match(action.stack, /^TimeoutError: POST .+ with Retry-After 30\.\n(?: .+\n)*? .+addon\.test\.mjs/);
    assert.deepEqual(local.requests.map(({ status, retryAfter }) => [status, retryAfter]), [[429, 30]]);
});

test("an unresponsive handler times out and late and immediate automatic response bodies are released", async () => {
    for (const dispatchTimeoutMs of [0, 30_001, Infinity]) {
        assert.throws(() => emulateAddon({ manifest, dispatchTimeoutMs }), RangeError);
    }
    const late = Promise.withResolvers();
    const signals = [];
    let cancelled = 0;
    const response = () => new Response(new globalThis.ReadableStream({ cancel() { cancelled++; } }));
    const local = emulateAddon({ manifest, dispatchTimeoutMs: 20, webhookRetryMs: [1], handler(request) {
        signals.push(request.signal);
        return signals.length === 1 ? late.promise : response();
    } });
    const created = await call(local, "/tags", write({ name: "Dispatch deadline" }));
    assert.equal(created.status, 201);
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[0].reason?.name, "TimeoutError");
    assert.equal(local.events[0].status, "RETRYING");
    late.resolve(response());
    await local.advance(1);
    assert.equal(local.events[0].status, "SUCCEEDED");
    assert.equal(cancelled, 2);
    const delayed = emulateAddon({ manifest, dispatchTimeoutMs: 20, async handler(request) {
        await once(request.signal, "abort");
        return response();
    } });
    await assert.rejects(delayed.sendLifecycle("INSTALLED"), { name: "TimeoutError" });
    assert.equal(cancelled, 3);
});

test("manifests support exactly the SDK event names and sign dispatch for all 51", async () => {
    for (const event of ["unknown", "new_tag", "toString", ["NEW_TAG"]]) {
        assert.throws(() => emulateAddon({ manifest: { key, webhooks: [{ event, path: "/" }] } }), /webhook event/);
    }
    const maxWebhooks = 20;
    assert.equal(CLOCKIFY_WEBHOOK_EVENT_NAMES.length, 51);
    for (let start = 0; start < CLOCKIFY_WEBHOOK_EVENT_NAMES.length; start += maxWebhooks) {
        const webhooks = CLOCKIFY_WEBHOOK_EVENT_NAMES.slice(start, start + maxWebhooks).map(event => ({ event, path: "/" }));
        const { local, requests } = capture({ manifest: { key, webhooks } });
        for (const { event } of webhooks) {
            await local.sendWebhook(event, { event });
            const request = requests.at(-1);
            claims(local, request.headers.get("clockify-signature"));
            assert.equal(request.headers.get("clockify-webhook-event-type"), event);
            assert.deepEqual(await request.json(), { event });
        }
    }
});

const minute = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z", description: "Review" };

test("before-write faults apply to the paired invoiced PATCH and page faults retain report envelopes", async () => {
    const userId = "owner";
    const sharedReports = ["first", "second"].map(id =>
        ({ id, userId, name: id, type: "SUMMARY", isPublic: false, visibleToUsers: null, visibleToUserGroups: null }));
    const local = createClockifyEmulator({ userId, seed: { sharedReports } });
    const entries = root(local) + "/time-entries";
    const timeEntryIds = [];
    for (const description of ["first", "second"]) {
        const created = await local.fetch(entries, write({ ...minute, description }));
        assert.equal(created.status, 201);
        timeEntryIds.push((await created.json()).id);
    }
    const mark = () => local.fetch(entries + "/invoiced", write({ invoiced: false, timeEntryIds }, "PATCH"));
    local.inject({ kind: "before-write", operation: "timeEntries.markInvoiced", remaining: 1 });
    assert.equal((await mark()).status, 503);
    assert.equal((await mark()).status, 200);
    const read = async page => {
        const result = await local.fetch(root(local) + "/shared-reports?pageSize=1&page=" + page);
        assert.equal(result.status, 200);
        return { last: result.headers.get("last-page"), ...await result.json() };
    };
    local.inject({ kind: "skip-page", operation: "sharedReports.list", page: 1, remaining: 1 });
    assert.deepEqual(await read(1), { count: 2, reports: [], last: "false" });
    const first = await read(1);
    assert.equal(first.reports[0].id, "first");
    local.inject({ kind: "repeat-page", operation: "sharedReports.list", page: 2, remaining: 1 });
    assert.deepEqual(await read(2), first);
    assert.equal((await read(2)).reports[0].id, "second");
});

function subscribed(events, scopes) {
    const webhooks = events.map(event => ({ event, path: "/" }));
    const { local, requests } = capture({ manifest: { key, scopes, webhooks }, rateLimit: false });
    async function commit(path, init, ...expected) {
        const result = await call(local, path, init);
        assert.ok(result.ok, init.method + " " + path + " returned " + result.status);
        assert.deepEqual(requests.map(req => req.headers.get("clockify-webhook-event-type")), expected);
        const payloads = [];
        for (const [index, event] of expected.entries()) {
            const request = requests[index];
            claims(local, request.headers.get("clockify-signature"));
            const payload = await request.json();
            assert.ok(decodeWebhookPayload(event, payload).ok, event + " " + JSON.stringify(payload));
            payloads.push(payload);
        }
        requests.length = 0;
        return payloads;
    }
    return { local, commit };
}

test("signed entry and timer deliveries preserve committed fields through deletion", async () => {
    const { local, commit } = subscribed([
        "NEW_TIME_ENTRY", "TIME_ENTRY_UPDATED", "TIME_ENTRY_DELETED", "NEW_TIMER_STARTED", "TIMER_STOPPED",
    ], ["TIME_ENTRY_WRITE"]);
    const [created] = await commit("/time-entries", write(minute), "NEW_TIME_ENTRY");
    assert.equal(created.tagIds, undefined);
    assert.equal(created.currentlyRunning, false);
    const path = "/time-entries/" + created.id;
    const [updated] = await commit(path, write({ ...minute, billable: false, description: "Edit" }, "PUT"), "TIME_ENTRY_UPDATED");
    const [deleted] = await commit(path, { method: "DELETE" }, "TIME_ENTRY_DELETED");
    // Recorded: the delivery of a deletion has no rates.
    assert.deepEqual(deleted, { ...updated, hourlyRate: null, costRate: null });
    assert.equal(deleted.description, "Edit");
    const [started] = await commit("/time-entries", write({ start: minute.start, description: "Timer" }), "NEW_TIMER_STARTED");
    assert.equal(started.timeInterval.end, null);
    assert.equal(started.currentlyRunning, true);
    const [stopped] = await commit("/user/" + local.userId + "/time-entries", write({ end: minute.end }, "PATCH"), "TIMER_STOPPED");
    assert.equal(stopped.id, started.id);
    assert.equal(stopped.timeInterval.end, minute.end);
});

test("a time-entry delivery has the recorded top-level fields and the entry's project, task, tags and user", async () => {
    const recorded = JSON.parse(readFileSync(new URL("../../wrapper/tests/fixtures/webhook-events/new-time-entry.json", import.meta.url)));
    const { local, commit } = subscribed(["NEW_TIME_ENTRY"], ["TIME_ENTRY_WRITE"]);
    const { projects, tasks } = local.fixtures;
    const tag = local.state.tags[0];
    const at = hour => ({ start: `2026-12-01T${hour}:00:00Z`, end: `2026-12-01T${hour}:01:00Z`, description: "Review" });
    const keys = Object.keys(recorded.payload).sort();
    const [plain] = await commit("/time-entries", write(at(10)), "NEW_TIME_ENTRY");
    assert.deepEqual(Object.keys(plain).sort(), keys);
    assert.deepEqual(plain.user, { id: local.userId, name: local.state.users[0].name, status: "ACTIVE", hourlyRate: null, costRate: null });
    const [tasked] = await commit("/time-entries", write({ ...at(11), projectId: projects.joined.id, taskId: tasks.joined.id }), "NEW_TIME_ENTRY");
    // A delivery names the task and the tags only as records: an add-on that reads taskId or tagIds gets nothing.
    assert.deepEqual(Object.keys(tasked).sort(), keys);
    assert.deepEqual([tasked.project.id, tasked.task.id, tasked.taskId, tasked.tags], [projects.joined.id, tasks.joined.id, undefined, []]);
    const [tagged] = await commit("/time-entries", write({ ...at(12), projectId: projects.public.id, tagIds: [tag.id] }), "NEW_TIME_ENTRY");
    assert.deepEqual(Object.keys(tagged).sort(), keys);
    assert.deepEqual([tagged.project.id, tagged.task, tagged.tagIds, tagged.tags.map(row => row.id)], [projects.public.id, null, undefined, [tag.id]]);
});

test("a rate needs the default currency of the workspace, with an add-on in the twin as without one", async () => {
    // No recording has a workspace without one.
    for (const local of [createClockifyEmulator({ decisions: "model" }), emulateAddon({ manifest: { key, scopes: ["PROJECT_WRITE"] } })]) {
        const path = root(local) + "/projects/" + local.fixtures.projects.public.id + "/users/" + local.userId + "/cost-rate";
        for (const currencies of [[{ id: "other", code: "EUR", isDefault: false }], undefined]) {
            local.workspace.currencies = currencies;
            const reply = await local.fetch(path, write({ amount: 2400 }, "PUT"));
            assert.deepEqual([reply.status, (await reply.json()).reason], [501, "The workspace has no default currency."]);
        }
    }
});

test("a rate whose result no recording shows answers 501, with an add-on in the twin as without one", async () => {
    const id = n => String(n).padStart(24, "0"), project = { public: true, archived: false, billable: true };
    const seed = { projects: [{ ...project, id: id(701), name: "zz-plain" }, { ...project, id: id(702), name: "zz-estimated", timeEstimate: { active: true, type: "AUTO", estimate: "PT0S" } }],
        tasks: [1, 2].map(n => ({ id: id(710 + n), projectId: id(702), name: "zz-task-" + n, status: "ACTIVE", estimate: "PT" + n + "H" })) };
    const options = { decisions: "model", settings: { isCostRateActive: false }, seed };
    for (const local of [createClockifyEmulator(options), emulateAddon({ ...options, manifest: { key, scopes: ["PROJECT_WRITE"] } })]) {
        const answers = [];
        for (const [path, body] of [
            ["/projects/" + id(701), { isPublic: true, billable: true, costRate: { amount: 2400 } }],
            ["/projects/" + id(702), { isPublic: true, billable: true, hourlyRate: { amount: 2400 } }],
        ]) {
            const reply = await local.fetch(root(local) + path, write(body, "PUT"));
            answers.push([reply.status, (await reply.json()).parameter]);
        }
        assert.deepEqual(answers, [[501, "settings.isCostRateActive"], [501, "seed.tasks"]]);
    }
});

test("project and member rate events identify the modified rates and effective instant", async () => {
    const { local, commit } = subscribed(["PROJECT_UPDATED", "BILLABLE_RATE_UPDATED", "COST_RATE_UPDATED"], ["PROJECT_WRITE"]);
    const id = local.fixtures.projects.public.id;
    const project = "/projects/" + id;
    const member = project + "/users/" + local.userId;
    const since = "2026-12-01T00:00:00Z";
    // Recorded: each changed rate is saved and reported first, then the update.
    const rates = write({ hourlyRate: { amount: 9000 }, costRate: { amount: 2500 } }, "PUT");
    const [first, hourly, , cost] = await commit(project, rates,
        "PROJECT_UPDATED", "BILLABLE_RATE_UPDATED", "PROJECT_UPDATED", "COST_RATE_UPDATED", "PROJECT_UPDATED");
    assert.deepEqual([first.hourlyRate, first.costRate], [{ amount: 9000 }, null]);
    assert.equal(hourly.amount, 9000);
    assert.equal(cost.amount, 2500);
    assert.equal(cost.currency.code, "USD");
    assert.equal(cost.rateChangeSource, "PROJECT");
    assert.equal(cost.modifiedEntity.id, id);
    await commit(project, rates, "PROJECT_UPDATED");
    await commit(member + "/cost-rate", write({ amount: 2400 }, "PUT"), "PROJECT_UPDATED", "COST_RATE_UPDATED");
    const [, changed] = await commit(member + "/hourly-rate", write({ amount: 7500, since }, "PUT"), "PROJECT_UPDATED", "BILLABLE_RATE_UPDATED");
    assert.equal(changed.rateChangeSource, "PROJECT_MEMBER");
    assert.equal(changed.since, since);
    assert.equal(changed.modifiedEntity.userId, local.userId);
    assert.equal(changed.modifiedEntity.costRate.amount, 2400);
    assert.equal(changed.modifiedEntity.hourlyRate.amount, 7500);
});

test("expense, assignment and invoice events use the stored record even for empty and partial HTTP replies", async () => {
    const { local, commit } = subscribed(["EXPENSE_CREATED", "EXPENSE_UPDATED", "EXPENSE_DELETED",
        "ASSIGNMENT_CREATED", "ASSIGNMENT_UPDATED", "ASSIGNMENT_DELETED", "NEW_INVOICE", "INVOICE_UPDATED"],
    ["PROJECT_WRITE", "EXPENSE_WRITE", "SCHEDULING_WRITE", "INVOICE_WRITE"]);
    const expense = (method, notes) => {
        const body = new globalThis.FormData();
        const fields = { amount: 1, billable: false, userId: local.userId, categoryId: local.state.expenseCategories[0].id,
            date: "2026-12-16T11:50:00Z", notes };
        for (const [key, value] of Object.entries(fields)) body.append(key, value);
        if (method === "PUT") body.append("changeFields", "NOTES");
        return { method, body };
    };
    const [created] = await commit("/expenses", expense("POST", "Bus"), "EXPENSE_CREATED");
    const path = "/expenses/" + created.id;
    const [updated] = await commit(path, expense("PUT", "Train"), "EXPENSE_UPDATED");
    const [deleted] = await commit(path, { method: "DELETE" }, "EXPENSE_DELETED");
    assert.equal(deleted.id, created.id);
    assert.equal(deleted.notes, "Train");
    assert.deepEqual(deleted, updated);

    const project = await (await call(local, "/projects", write({ name: "Ferry", isPublic: true }))).json();
    const base = "/scheduling/assignments/recurring";
    const period = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z", note: project.name };
    const [draft] = await commit(base, write({ ...period, userId: local.userId, projectId: project.id,
        recurringAssignment: { repeat: false, weeks: 1 }, hoursPerDay: 1 }), "ASSIGNMENT_CREATED");
    const target = base + "/" + draft.id;
    const [saved] = await commit(target, write({ ...period, seriesUpdateOption: "THIS_ONE", hoursPerDay: 2 }, "PATCH"), "ASSIGNMENT_UPDATED");
    const [removed] = await commit(target + "?seriesUpdateOption=THIS_ONE", { method: "DELETE" }, "ASSIGNMENT_DELETED");
    assert.deepEqual(removed, saved);
    assert.equal(removed.hoursPerDay, 2);

    const input = { clientId: local.state.clients[0].id, currency: "USD", number: "INV-01",
        issuedDate: "2026-12-16T11:50:00Z", dueDate: "2026-12-23T12:00:00Z" };
    // Each recorded invoice delivery, for the same request. It names no workspace and no client name.
    const recorded = file => {
        const { payload } = JSON.parse(readFileSync(new URL("../../spec/evidence/webhook-deliveries/" + file, import.meta.url)));
        return { ...payload, ...input, userId: local.userId };
    };
    const [invoice] = await commit("/invoices", write(input), "NEW_INVOICE");
    const billing = "/invoices/" + invoice.id;
    const { companyId } = await (await local.fetch(root(local) + billing)).json();
    assert.deepEqual(invoice, { ...recorded("new-invoice.json"), id: invoice.id, companyId });
    const [noted] = await commit(billing, write({ ...input, subject: "zz rec", note: "rec" }, "PUT"), "INVOICE_UPDATED");
    assert.deepEqual(noted, { ...recorded("invoice-updated.json"), id: invoice.id });
    assert.deepEqual(local.unrecorded(), []);
    // No recorded delivery has a discount or a tax. A read gives the same names these units (money-items.json, money-settings.json).
    await call(local, billing + "/items", write({ description: "Work", itemType: "Service", quantity: 150, unitPrice: 5000, applyTaxes: "NONE" }));
    const [billed] = await commit(billing, write({ ...input, discountPercent: 12, taxPercent: 7.5, visibleZeroFields: ["TAX_2"], companyId }, "PUT"), "INVOICE_UPDATED");
    const read = await (await local.fetch(root(local) + billing)).json();
    for (const key of ["subtotal", "discount", "discountAmount", "tax", "tax2", "taxAmount", "amount", "visibleZeroFields", "companyId"]) {
        assert.deepEqual(billed[key], read[key], key);
    }
    // The form of a line in a delivery is recorded (webhook-log/records.json, step 5). An update that begins to show the second tax puts it on the line.
    assert.deepEqual(billed.items, [{ invoiceItemId: null, order: 1, description: "Work", quantity: 150, unitPrice: 5000, entityIds: [],
        invoiceItemEntityType: null, itemType: "Service", applyTaxes: "TAX2", tax: false, tax2: false, entityType: null, amount: 7500 }]);
    assert.deepEqual(local.unrecorded().map(({ event, change }) => [event, change]), [["INVOICE_UPDATED", "invoices.update"]]);
    assert.deepEqual([billed.subtotal, billed.discountAmount, billed.amount, billed.discountPercent, billed.taxPercent], [7500, 900, 6600, 12, 7.5]);
});

test("each automatic named record and user delivery decodes as the event on its signature path", async () => {
    const { local, commit } = subscribed([
        "NEW_PROJECT", "PROJECT_UPDATED", "PROJECT_DELETED", "NEW_TASK", "TASK_UPDATED", "TASK_DELETED",
        "NEW_CLIENT", "CLIENT_UPDATED", "CLIENT_DELETED", "NEW_TAG", "TAG_UPDATED", "TAG_DELETED",
        "USER_GROUP_CREATED", "USER_GROUP_UPDATED", "USER_GROUP_DELETED", "USER_UPDATED",
    ], ["PROJECT_WRITE", "TASK_WRITE", "CLIENT_WRITE", "TAG_WRITE", "GROUP_WRITE", "CUSTOM_FIELDS_WRITE", "USER_WRITE"]);
    const name = "Transport";
    for (const [resource, event, create, update] of [
        ["/clients", "CLIENT", { name }, { name, archived: true }],
        ["/tags", "TAG", { name }, { name: "Travel" }],
        ["/user-groups", "USER_GROUP", { name }, { name: "Travel" }],
        ["/projects/" + local.fixtures.projects.public.id + "/tasks", "TASK", { name }, { name, status: "DONE" }],
        ["/projects", "PROJECT", { name, isPublic: true }, { name, isPublic: true, archived: true }],
    ]) {
        const [record] = await commit(resource, write(create), event === "USER_GROUP" ? "USER_GROUP_CREATED" : "NEW_" + event);
        const path = resource + "/" + record.id;
        await commit(path, write(update, "PUT"), event + "_UPDATED");
        const [removed] = await commit(path, { method: "DELETE" }, event + "_DELETED");
        assert.equal(removed.id, record.id);
    }
    const field = await (await local.fetch(root(local) + "/custom-fields", write({
        name: "Region", type: "TXT", entityType: "USER", status: "VISIBLE", required: false, onlyAdminCanEdit: false,
    }))).json();
    const id = local.fixtures.otherUserId;
    await commit("/users/" + id + "/custom-field/" + field.id + "/value", write({ value: "West" }, "PUT"), "USER_UPDATED");
    const [user] = await commit("/member-profile/" + id, write({
        userCustomFields: [{ customFieldId: field.id, value: "North" }],
    }, "PATCH"), "USER_UPDATED");
    assert.equal(user.id, id);
});

test("app-only changes and time-off writes deliver decodable payloads in the recorded shapes", async () => {
    const events = ["NEW_APPROVAL_REQUEST", "APPROVAL_REQUEST_STATUS_UPDATED", "TIME_OFF_REQUESTED", "TIME_OFF_REQUEST_UPDATED",
        "TIME_OFF_REQUEST_APPROVED", "TIME_OFF_REQUEST_STARTED", "TIME_OFF_REQUEST_REJECTED", "TIME_OFF_REQUEST_WITHDRAWN",
        "BALANCE_UPDATED", "USERS_INVITED_TO_WORKSPACE", "USER_JOINED_WORKSPACE", "USER_DEACTIVATED_ON_WORKSPACE",
        "USER_ACTIVATED_ON_WORKSPACE", "USER_EMAIL_CHANGED", "USER_DELETED_FROM_WORKSPACE", "LIMITED_USERS_ADDED_TO_WORKSPACE",
        "TIME_ENTRY_SPLIT", "TIME_ENTRY_RESTORED", "TIME_ENTRY_DELETED"];
    const local = emulateAddon({ manifest: { key, webhooks: events.map(event => ({ event, path: "/" })) },
        rateLimit: false, decisions: "model", handler: async request => {
            seen.push([request.headers.get("clockify-webhook-event-type"), await request.json()]);
            return new Response(null, { status: 200 });
        } });
    const seen = [];
    const rest = async (path, init) => {
        const response = await local.fetch(root(local) + path, init);
        assert.ok(response.ok, path + " returned " + response.status);
        return response.status === 204 ? null : response.json();
    };
    try {
        await rest("/time-entries", write({ ...minute, start: "2026-12-16T09:00:00Z", end: "2026-12-16T10:00:00Z" }));
        const { record: approval } = await local.act("approvals.submit");
        await local.act("approvals.updateStatus", { approvalRequestId: approval.id, state: "APPROVED" });
        const policy = await rest("/time-off/policies", write({ name: "Leave", timeUnit: "DAYS", allowNegativeBalance: true, approve: { requiresApproval: true }, everyoneIncludingNew: true }));
        const leave = day => rest("/time-off/policies/" + policy.id + "/requests",
            write({ note: "Leave", timeOffPeriod: { period: { start: day, end: day, days: 1 } } }));
        const approved = await leave("2026-12-16");
        await local.act("timeOff.update", { requestId: approved.id, note: "Trip" });
        await local.act("timeOff.changeTimeOffRequestStatus", { requestId: approved.id, status: "APPROVED" });
        await local.act("timeOff.start", { requestId: approved.id });
        const rejected = await leave("2027-01-04");
        await local.act("timeOff.changeTimeOffRequestStatus", { requestId: rejected.id, status: "REJECTED" });
        const withdrawn = await leave("2027-01-05");
        await rest("/time-off/policies/" + policy.id + "/requests/" + withdrawn.id, { method: "DELETE" });
        await rest("/time-off/balance/policy/" + policy.id, write({ userIds: [local.userId], value: 3, note: "Carry-over" }, "PATCH"));
        const { record: [invited] } = await local.act("workspaces.addUser", { emails: ["new@example.com"] });
        await local.act("workspaces.joinUser", { userId: invited.id });
        await local.act("workspaces.updateUserStatus", { userId: invited.id, status: "INACTIVE" });
        const people = await rest("/users?status=INACTIVE&memberships=WORKSPACE");
        assert.deepEqual(people.map(row => [row.id, row.status, row.memberships[0].membershipStatus]), [[invited.id, "ACTIVE", "INACTIVE"]]);
        await local.act("workspaces.updateUserStatus", { userId: invited.id, status: "ACTIVE" });
        await local.act("workspaces.changeUserEmail", { userId: invited.id, email: "renamed@example.com" });
        await local.act("workspaces.removeMember", { userId: invited.id });
        await local.act("workspaces.addLimitedUsers", { names: ["Kiosk"] });
        // No recording deletes an entry of the approved week.
        const entry = await rest("/time-entries", write({ ...minute, start: "2026-12-02T09:00:00Z", end: "2026-12-02T10:00:00Z" }));
        const { record: halves } = await local.act("timeEntries.split", { timeEntryId: entry.id });
        assert.deepEqual(halves.map(row => row.timeInterval.duration), ["PT30M", "PT30M"]);
        await rest("/time-entries/" + entry.id, { method: "DELETE" });
        await local.act("timeEntries.restore", { timeEntryId: entry.id });
        assert.ok(local.state.entries.some(row => row.id === entry.id));
        await assert.rejects(local.act("timeEntries.restore", { timeEntryId: entry.id }), /Unknown deleted record/);
        await assert.rejects(local.act("approvals.updateStatus", { approvalRequestId: approval.id, state: "DONE" }), /Supply a state/);
        assert.deepEqual(seen.map(([event]) => event), ["NEW_APPROVAL_REQUEST", "APPROVAL_REQUEST_STATUS_UPDATED",
            "TIME_OFF_REQUESTED", "TIME_OFF_REQUEST_UPDATED", "TIME_OFF_REQUEST_APPROVED", "TIME_OFF_REQUEST_STARTED",
            "TIME_OFF_REQUESTED", "TIME_OFF_REQUEST_REJECTED", "TIME_OFF_REQUESTED", "TIME_OFF_REQUEST_WITHDRAWN", "BALANCE_UPDATED",
            "USERS_INVITED_TO_WORKSPACE", "USER_JOINED_WORKSPACE", "USER_DEACTIVATED_ON_WORKSPACE", "USER_ACTIVATED_ON_WORKSPACE",
            "USER_EMAIL_CHANGED", "USER_DELETED_FROM_WORKSPACE", "LIMITED_USERS_ADDED_TO_WORKSPACE", "TIME_ENTRY_SPLIT",
            "TIME_ENTRY_DELETED", "TIME_ENTRY_RESTORED"]);
        for (const [event, payload] of seen) {
            const named = Object.hasOwn(payload, "workspaceId") ? { workspaceId: local.workspaceId } : {};
            assert.ok(decodeWebhookPayload(event, payload, named).ok, event + " " + JSON.stringify(payload));
        }
        const byEvent = Object.fromEntries(seen);
        assert.equal(Object.hasOwn(byEvent.USER_DEACTIVATED_ON_WORKSPACE, "workspaceId"), false);
        assert.match(byEvent.BALANCE_UPDATED.value, /^\+3d$/);
        assert.equal(byEvent.USER_EMAIL_CHANGED.oldEmail, "new@example.com");
        assert.equal(byEvent.TIME_OFF_REQUEST_APPROVED.status.changedByUserId, local.userId);
        assert.deepEqual(byEvent.USERS_INVITED_TO_WORKSPACE.invitedUserEmails, ["new@example.com"]);
        await assert.rejects(local.act("tags.create"), /Choose a change/);
    } finally {
        await local.close();
    }
});

test("currency and time zone switches change the workspace, the caller profile and the viewer token", async () => {
    const local = emulateAddon({ manifest, currency: "EUR", timeZone: "Europe/Belgrade" });
    try {
        const workspace = await (await call(local, "")).json();
        assert.deepEqual(workspace.currencies.filter(item => item.isDefault).map(item => item.code), ["EUR"]);
        assert.equal(JSON.stringify(workspace).includes('"USD"'), false);
        const caller = local.state.users.find(user => user.id === local.userId);
        assert.equal(caller.settings.timeZone, "Europe/Belgrade");
        let viewer;
        const spy = emulateAddon({ manifest, timeZone: "Asia/Tokyo", handler(request) {
            viewer = new URL(request.url).searchParams.get("auth_token");
            return new Response(null, { status: 204 });
        } });
        await spy.sendComponent();
        // Measured: a component token carries no timezone claim; the zone lives in the user's settings.
        assert.equal(Object.hasOwn(fromBase64(viewer.split(".")[1]), "timezone"), false);
        assert.equal(spy.state.users.find(user => user.id === spy.userId).settings.timeZone, "Asia/Tokyo");
        await spy.close();
    } finally {
        await local.close();
    }
    assert.throws(() => emulateAddon({ manifest, currency: "euro" }), /three-letter/);
    assert.throws(() => emulateAddon({ manifest, timeZone: "Mars/Olympus" }), /IANA/);
});

test("act submits the week of the person's own time zone, and the person can withdraw it while it is pending", async () => {
    // The week of a person two hours east of UTC, as Clockify answered it.
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reads-role-admin-nulls.json", import.meta.url), "utf8"));
    const { dateRange } = rows[7].response.find(item => item.approvalRequest.dateRange.start.endsWith("T22:00:00Z")).approvalRequest;
    const local = emulateAddon({ manifest: { key }, timeZone: "Europe/Berlin", handler: () => new Response() });
    try {
        await assert.rejects(local.act("approvals.submit", { start: "2026-08-20T10:00:00Z" }), /No time or expenses in this period/);
        assert.equal((await local.fetch(root(local) + "/time-entries", write({ ...minute, start: "2026-08-20T10:00:00Z", end: "2026-08-20T11:00:00Z" }))).status, 201);
        for (const start of ["2026-08-16T22:30:00Z", "2026-08-23T21:30:00Z"]) {
            const { record } = await local.act("approvals.submit", { start });
            assert.deepEqual(record.dateRange, dateRange);
            const withdraw = () => local.act("approvals.updateStatus", { approvalRequestId: record.id, state: "WITHDRAWN_SUBMISSION" });
            assert.equal((await withdraw()).record.status.state, "WITHDRAWN_SUBMISSION");
            await assert.rejects(withdraw(), /Only the owner withdraws a submission, while it is pending/);
        }
        const { settings } = local.state.users.find(user => user.id === local.userId);
        // The week from Wednesday that holds Tuesday, 25 August, in Berlin.
        settings.weekStart = "WEDNESDAY";
        const { record } = await local.act("approvals.submit", { start: "2026-08-24T22:30:00Z" });
        assert.deepEqual([record.dateRange, record.owner.startOfWeek], [{ start: "2026-08-18T22:00:00Z", end: "2026-08-25T21:59:59Z" }, "WEDNESDAY"]);
        settings.weekStart = "SUNDAY";
        await assert.rejects(local.act("approvals.submit"), /whose week starts on SUNDAY/);
        settings.weekStart = "MONDAY";
        local.workspace.workspaceSettings.approvalSettings.approvalPeriod = "MONTHLY";
        // The month of 24 August in Berlin, for the time alone. The change of the period withdrew the request for the week.
        const month = await local.act("approvals.submit", { start: "2026-08-24T22:30:00Z" });
        assert.deepEqual([month.record.type, month.record.dateRange], ["TIMESHEET", { start: "2026-07-31T22:00:00Z", end: "2026-08-31T21:59:59Z" }]);
        assert.equal(local.state.approvals.find(({ id }) => id === record.id).status.state, "WITHDRAWN_SUBMISSION");
        local.workspace.workspaceSettings.expenseApprovalSettings = { approvalEnabled: true, approvalPeriod: "MONTHLY", approvalRoles: ["ADMIN"] };
        await local.act("approvals.updateStatus", { approvalRequestId: month.record.id, state: "WITHDRAWN_SUBMISSION" });
        const both = await local.act("approvals.submit", { start: "2026-08-24T22:30:00Z" });
        assert.deepEqual([both.record.type, both.record.dateRange], ["TIMESHEET_AND_EXPENSE", month.record.dateRange]);
        local.workspace.workspaceSettings.approvalSettings.approvalPeriod = "WEEKLY";
        await assert.rejects(local.act("approvals.submit"), /No recording has this pair of approval periods/);
    } finally {
        await local.close?.();
    }
});
