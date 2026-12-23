// Who a request with an add-on token acts as, and when a token works. Every expected answer comes from the two recordings of
// scripts/live/addon-user-token-probe.mjs and from addon-installation-token.json, not from the twin.
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import life from "../../spec/evidence/recordings/addon-installation-token.json" with { type: "json" };
import closed from "../../spec/evidence/recordings/addon-user-tokens-closed.json" with { type: "json" };
import expenseRecording from "../../spec/evidence/recordings/addon-user-tokens-expenses.json" with { type: "json" };
import recording from "../../spec/evidence/recordings/addon-user-tokens.json" with { type: "json" };
import scopeMap from "../../spec/surface/addon-scopes.json" with { type: "json" };
import { emulateAddon } from "../addon.mjs";
import { emulatorSettings } from "../emulator.mjs";

const scopes = [...new Set(scopeMap.operations.map(({ addonScope }) => addonScope.scope).filter(Boolean))];
const absentId = "5f0000000000000000000001";
const apiRoot = "https://developer.clockify.me/api";
const auth = token => ({ "X-Addon-Token": token });
const claimsOf = token => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
const root = local => "/workspaces/" + local.workspaceId;
const write = (method, body) => ({ method, body: JSON.stringify(body) });

async function answered(reply) {
    const text = await reply.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: reply.status, data };
}

/** The twin of the recorded workspace, with an add-on that keeps the token of each page it is asked for. */
function twin(options = {}) {
    const seen = [];
    const local = emulateAddon({ manifest: { key: "example.tokens", scopes, components: [{ path: "/page" }] }, developer: true,
        plan: "ENTERPRISE", handler(request) {
            seen.push(new URL(request.url).searchParams.get("auth_token"));
            return new Response();
        }, ...options });
    const page = async viewer => {
        await local.sendComponent("/page", viewer);
        return seen.at(-1);
    };
    const call = async (token, path, init = {}) => answered(await local.fetch(path, { headers: auth(token), ...init }));
    const exchange = (headers, id, base = apiRoot) => local.fetch(base + "/addon/user/" + id + "/token", { method: "POST", headers });
    return { local, page, call, exchange };
}

test("an add-on without a rights check lets no member delete another person's entry", async () => {
    // The action of this add-on passes the viewer's token on and checks nothing itself.
    const local = emulateAddon({ manifest: { key: "example.unchecked", scopes }, async handler(request) {
        const { id } = await request.json();
        return local.fetch(root(local) + "/time-entries/" + id, { method: "DELETE", headers: auth(request.headers.get("x-addon-token")) });
    } });
    const { own, other } = local.fixtures.entries;
    const press = (id, role) => local.sendFromComponent("/actions/delete", { method: "POST", body: { id }, role });
    const recorded = recording.comparisons.find(row => row.role === "member" && row.operation === "timeEntries.delete").userToken;
    const refused = await answered(await press(own.id, "member"));
    assert.deepEqual(refused, { status: recorded.status, data: { code: recorded.code, message: recorded.message } });
    assert.ok(local.state.entries.some(entry => entry.id === own.id));
    assert.equal((await press(other.id, "owner")).status, 204);
    assert.equal(local.state.entries.some(entry => entry.id === other.id), false);
});

// The recorded request, with the recorded people and records replaced by those of the twin.
function requestOf(row, people, ids, local) {
    const { own, other } = local.fixtures.entries;
    const entry = (row.note?.includes("of the member") ? other : own).id;
    const fill = value => JSON.parse(JSON.stringify(value)
        .replaceAll(people.owner, ids.owner).replaceAll(people.member, ids.member)
        .replaceAll("000000000000000000000009", local.fixtures.projects.public.id));
    const path = fill(row.path).replace("/workspaces/000000000000000000000001", root(local))
        .replace(/(time-entries\/)\d{24}$/, "$1" + entry).replace(/(approval-requests\/)\d{24}$/, "$1" + absentId)
        .replace(/(expenses\/)\d{24}$/, "$1" + local.state.expenses.find(expense => expense.userId === ids[row.role])?.id);
    const query = row.query ? "?" + new URLSearchParams(fill(row.query)) : "";
    // The redaction of the recording leaves out the state of an approval, and the type and the filter of a shared report.
    const body = row.operation === "approvals.updateStatus" ? { state: "APPROVED" } : row.body && fill(row.body);
    if (row.operation === "sharedReports.create") {
        Object.assign(body, { type: "SUMMARY", fixedDate: true, filter: { dateRangeStart: "2024-02-06T00:00:00.000Z",
            dateRangeEnd: "2024-02-06T23:59:59.999Z", timeZone: "UTC", exportType: "JSON", amountShown: "EARNED",
            projects: { ids: [local.fixtures.projects.public.id], contains: "CONTAINS", status: "ALL" }, summaryFilter: { groups: ["USER"] } } });
    }
    return [path + query, { method: row.method, ...(body && { body: JSON.stringify(body) }) }];
}

// The recorded 403 of projects.create shows that the role of this team manager does not let them create a project.
const scope = { teamManagerCreation: false };

test("a user token gets the recorded answer of each compared operation, and the answer of its person's API key where both are the same", async () => {
    const worlds = new Map();
    const world = (role, credential) => {
        const name = role + " " + credential;
        if (!worlds.has(name)) {
            const made = twin({ decisions: "model", scope, settings: { ...emulatorSettings(),
                onlyAdminsCreateProject: recording.context.workspaceSettings.onlyAdminsCreateProject } });
            const ids = { owner: made.local.userId, member: made.local.fixtures.otherUserId };
            ids[role] ??= made.local.asRole(role).userId;
            const { roles } = made.local.state.users.find(({ id }) => id === ids[role]);
            if (role === "team_manager") roles[0].entities = [{ id: ids.member }];
            made.local.state.expenseCategories.push({ id: "5eed00000000000000000001", name: "Travel", archived: false, hasUnitPrice: false, priceInCents: 0, unit: "" });
            made.local.state.expenses.push({ id: "5eed00000000000000000002", userId: ids[role], date: "2026-11-10T12:00:00Z", quantity: 5, total: 500,
                projectId: made.local.fixtures.projects.public.id, categoryId: "5eed00000000000000000001", billable: true, notes: "Seeded" });
            worlds.set(name, { ...made, ids });
        }
        return worlds.get(name);
    };
    const wrong = [];
    for (const { people, comparisons } of [recording, expenseRecording]) {
        for (const row of comparisons) {
            const name = row.role + " " + row.operation;
            const got = {};
            for (const credential of ["apiKey", "userToken"]) {
                const { local, page, ids } = world(row.role, credential);
                const [path, init] = requestOf(row, people, ids, local);
                // The recorded entry already belonged to the project that the update names.
                const { own, other } = local.fixtures.entries, project = row.operation === "timeEntries.update" ? local.fixtures.projects.public.id : null;
                for (const entry of local.state.entries) if ([own.id, other.id].includes(entry.id)) entry.projectId = project;
                const reply = await answered(credential === "apiKey" ? await local.asRole(row.role, { scope }).fetch(path, init) :
                    await local.fetch(path, { ...init, headers: auth(await page({ user: ids[row.role] })) }));
                const { status, code, message } = row[credential];
                got[credential] = reply;
                if (reply.status !== status || (status >= 400 && status !== 404 && (reply.data.code !== code || reply.data.message !== message))) {
                    wrong.push([name, credential, reply.status, reply.data?.message, "recorded", status, message]);
                }
            }
            if (row.equal && row.method === "GET") assert.deepEqual(got.userToken, got.apiKey, name);
        }
    }
    assert.deepEqual(wrong, []);
});

test("each kind of token reads the recorded current user", async () => {
    const { local, page, call, exchange } = twin();
    const owner = (await call(local.authToken, "/user")).data;
    // Recorded: the installation token names the add-on's own user, and Clockify answers it with the owner's profile.
    assert.equal(recording.installation.find(row => row.operation === "users.getCurrentUser").idOf, "owner");
    assert.equal(owner.id, local.userId);
    assert.notEqual(claimsOf(local.authToken).user, local.userId);
    for (const role of ["owner", "admin", "team_manager", "member"]) {
        const id = local.asRole(role).userId;
        assert.equal((await call(await page({ role }), "/user")).data.id, id, role);
    }
    const own = await (await exchange(auth(local.authToken), local.addonUserId)).text();
    assert.equal(expenseRecording.installation.find(row => row.operation === "users.getCurrentUser").idIs, "owner");
    assert.equal((await call(own, "/user")).data.id, local.userId);
    const unmeasured = await call(own, root(local) + "/tags");
    assert.equal(unmeasured.status, 501);
    assert.match(unmeasured.data.reason, /add-on's own user/);
});

test("the installation token acts as the workspace owner, also when the emulator's user is a member", async () => {
    for (const role of ["owner", "member"]) {
        const { local, call } = twin({ role });
        const owner = (await call(local.authToken, "/user")).data.id;
        assert.equal(owner === local.userId, role === "owner");
        // Each recorded owner has these two codes.
        const { data: people } = await call(local.authToken, root(local) + "/users?include-roles=true");
        if (role === "member") assert.deepEqual(people.find(({ id }) => id === owner).roles.map(binding => binding.role), ["WORKSPACE_OWN", "WORKSPACE_ADMIN"]);
        const at = new Date(local.now() - 3_600_000).toISOString().replace(/\.\d+Z/, "Z"), end = new Date(local.now()).toISOString().replace(/\.\d+Z/, "Z");
        const made = await call(local.authToken, root(local) + "/time-entries", write("POST", { start: at, end, description: "Logged by a job" }));
        assert.equal(made.status, 201);
        assert.equal(made.data.userId, owner);
        const others = local.state.entries.find(entry => entry.id === local.fixtures.entries.other.id);
        assert.notEqual(others.userId, owner);
        assert.equal((await call(local.authToken, root(local) + "/time-entries/" + others.id, { method: "DELETE" })).status, 204);
    }
});

test("the exchange route gives each caller the recorded answer", async () => {
    const { local, page, call, exchange } = twin();
    const ids = { owner: local.userId, member: local.fixtures.otherUserId };
    for (const role of ["admin", "team_manager"]) ids[role] = local.asRole(role).userId;
    ids["add-on user"] = local.addonUserId;
    ids.nobody = absentId;
    const credentials = { "the installation token": auth(local.authToken), "the owner's API key": { "X-Api-Key": "local" },
        "a token that Clockify did not sign": auth("e30.e30.e30"), "no credential": {} };
    for (const [name, role] of [["owner's", "owner"], ["admin's", "admin"], ["team manager's", "team_manager"], ["member's", "member"]]) {
        credentials[`the ${name} user token`] = auth(await page({ user: ids[role] }));
    }
    for (const row of recording.exchange) {
        const [, base, target] = /^(\/api(?:\/v1)?)\/addon\/user\/(.+)\/token$/.exec(row.path);
        const id = target.startsWith("<") ? ids[target.slice(1, -1)] : target;
        const reply = await exchange(credentials[row.case.split(", ")[0]], id, "https://developer.clockify.me" + base);
        assert.equal(reply.status, row.status, row.case);
        assert.equal(reply.headers.get("content-type"), row.contentType, row.case);
        const text = await reply.text();
        if (row.status !== 200) {
            assert.deepEqual(JSON.parse(text), JSON.parse(row.body.replace(target, id)), row.case);
            continue;
        }
        const claims = claimsOf(text);
        const { lifetimeSeconds, ...recorded } = row.claims;
        assert.deepEqual(Object.keys(claims).sort(), Object.keys(recorded).sort(), row.case);
        assert.equal(claims.exp - claims.iat, lifetimeSeconds);
        assert.equal(claims.workspaceRole, recorded.workspaceRole, row.case);
        assert.equal(claims.user, id, row.case);
        for (const service of ["backendUrl", "reportsUrl", "ptoUrl"]) assert.equal(claims[service], recorded[service]);
        assert.equal((await call(text, "/user")).data.id, id === local.addonUserId ? local.userId : id, row.case);
    }
    assert.equal(local.requests.filter(({ action }) => action === "addon.exchangeToken").length, recording.exchange.length);
});

test("the exchange follows the URL claim of the token, as the official document says", async () => {
    for (const options of [{}, { developer: false }, { developer: false, region: "eu" }]) {
        const { local, exchange } = twin(options);
        const reply = await exchange(auth(local.authToken), local.fixtures.otherUserId, claimsOf(local.authToken).backendUrl);
        assert.equal(reply.status, 200);
        assert.equal(claimsOf(await reply.text()).user, local.fixtures.otherUserId);
    }
});

test("without a user, an add-on token lists everybody's expenses to an administrator, and an API key the caller's", async () => {
    const { local, page, call } = twin({ decisions: "model" });
    const member = local.fixtures.otherUserId;
    const expense = { workspaceId: local.workspaceId, categoryId: local.state.expenseCategories[0].id, date: "2026-11-10T12:00:00Z", quantity: 1, total: 100, billable: false };
    local.state.expenses.push({ ...expense, id: "e00000000000000000000001", userId: local.userId }, { ...expense, id: "e00000000000000000000002", userId: member });
    const list = root(local) + "/expenses?page-size=5";
    const users = ({ status, data }) => {
        assert.equal(status, 200);
        assert.equal(data.expenses.count, data.expenses.expenses.length);
        return data.expenses.expenses.map(row => row.userId).sort();
    };
    const recorded = expenseRecording.comparisons.find(({ role, note }) => role === "owner" && !note);
    assert.deepEqual(Object.keys(recorded.apiKey.listedOf), ["owner"]);
    assert.ok(Object.keys(recorded.userToken.listedOf).includes("member"));
    assert.deepEqual(users(await answered(await local.fetch(list))), [local.userId]);
    assert.deepEqual(users(await call(await page({ role: "owner" }), list)), [local.userId, member].sort());
    assert.deepEqual(users(await call(local.authToken, list)), [local.userId, member].sort());
});

test("a page token names its viewer with the role that this person holds, and an impossible viewer is refused", async () => {
    const { local, page } = twin();
    const member = local.fixtures.otherUserId;
    const claims = claimsOf(await page({ role: "member" }));
    assert.deepEqual([claims.user, claims.workspaceRole], [member, "REGULAR_USER"]);
    assert.equal(claimsOf(await page({ user: member })).user, member);
    assert.equal(claimsOf(await page({ user: member, role: "member" })).user, member);
    // Recorded: Clockify tells an owner and an admin apart, and nobody else.
    for (const { path, claims: recorded } of recording.exchange.filter(row => /^the installation token, for the \w+$/.test(row.case))) {
        const role = /<(\w+)>/.exec(path)[1];
        assert.equal(claimsOf(await page({ role })).workspaceRole, recorded.workspaceRole, role);
    }
    await assert.rejects(async () => page({ user: member, role: "owner" }), /holds the role member, not owner/);
    await assert.rejects(async () => page({ user: local.userId, role: "member" }), /holds the role owner, not member/);
    local.state.users.find(user => user.id === member).status = "INACTIVE";
    await assert.rejects(async () => page({ user: member }), /not an active member/);
});

test("a token whose person lost the signed role gets no answer, because no recording shows one", async () => {
    const { local, page, call } = twin();
    const token = await page({ role: "member" });
    assert.equal((await call(token, root(local) + "/tags")).status, 200);
    local.state.users.find(user => user.id === local.fixtures.otherUserId).roles = [{ role: "WORKSPACE_ADMIN" }];
    const { status, data } = await call(token, root(local) + "/tags");
    assert.equal(status, 501);
    assert.match(data.reason, /no longer holds the role/);
});

test("a change of the workspace reaches a viewer who was already seen", async () => {
    const { local, page, call } = twin();
    const token = await page({ role: "member" });
    const currencies = async () => (await call(token, root(local))).data.currencies.map(({ code }) => code);
    const before = await currencies();
    local.configure({ currencies: [{ code: "RSD", isDefault: true }] });
    assert.notDeepEqual(before, ["RSD"]);
    assert.deepEqual(await currencies(), ["RSD"]);
});

test("a page for a role leaves a caller that the test bound with asUser as it was", async () => {
    const { local, page } = twin();
    const member = local.fixtures.otherUserId;
    const caller = local.asUser(member, { settings: { ...emulatorSettings(), onlyAdminsCreateTag: true } });
    const tags = async () => (await caller.fetch(root(local) + "/tags")).status;
    assert.equal(await tags(), 200);
    await page({ role: "member" });
    assert.equal(await tags(), 200);
});

test("the emulator's own user loses the exchange and every request with the role that the token was signed for", async () => {
    const { local, page, call, exchange } = twin();
    const token = await page();
    const owner = local.state.users.find(user => user.id === local.userId);
    const member = local.fixtures.otherUserId;
    assert.equal((await exchange(auth(token), member)).status, 200);
    owner.roles = [];
    for (const reply of [await answered(await exchange(auth(token), member)), await call(token, "/user")]) {
        assert.equal(reply.status, 501);
        assert.match(reply.data.reason, /no longer holds the role/);
    }
    // A page that this person opens now names the new role. The emulator still runs with the old one.
    const moved = await call(await page(), "/user");
    assert.equal(moved.status, 501);
    assert.match(moved.data.reason, /Create the emulator with that role/);
});

test("the installation token gets a reason when the roster has an owner who cannot act", async () => {
    const targetId = twin().local.workspaceId, left = [{ membershipType: "WORKSPACE", targetId, membershipStatus: "INACTIVE" }];
    for (const broken of [{ memberships: left }, { name: "redacted" }]) {
        const users = [{ id: "0000000000000000000000aa", name: "Olive", status: "ACTIVE", roles: [{ role: "OWNER" }], ...broken }];
        const { local, call, exchange } = twin({ role: "member", seed: { users } });
        for (const reply of [await call(local.authToken, "/user"), await answered(await exchange(auth(local.authToken), local.userId))]) {
            assert.equal(reply.status, 501, JSON.stringify(broken));
            assert.equal(reply.data.parameter, "seed.users");
            assert.match(reply.data.reason, /owner/);
        }
        assert.throws(() => local.asRole("owner"), /already has an owner/);
    }
});

/** The recorded request with the records of the twin. An ID that names nobody in the recording names nobody here either. */
function closedRequest({ method, path, query, body, note }, local, hook) {
    const known = note === "a complete body";
    const target = path.replace("/workspaces/000000000000000000000001", root(local)).replace("{workspaceId}", local.workspaceId)
        .replace("{addonId}", local.addonId).replace(/(webhooks\/)\d{24}/, "$1" + hook).replace(/\d{24}/g, id => id === local.workspaceId || id === hook ? id : absentId);
    // The redaction of the recording leaves out the address and the source of a webhook, and the number of days of a balance.
    const whole = known && target.includes("/webhooks") ? { ...body, url: "https://example.invalid/hook", triggerSource: [local.workspaceId] } :
        body?.policyId ? { ...body, balance: 1, note: "Example" } : target.includes("/balance/assignment/") ? { balance: 1, note: "Example" } : body;
    return [target + (query ? "?" + new URLSearchParams(query) : ""), whole ? write(method, whole) : { method }];
}

test("an operation that is closed to add-ons gives a user token the recorded answer: the body first, then the right of the person, then the add-on", async () => {
    const wrong = [];
    for (const [index, row] of closed.comparisons.entries()) {
        const { local, page, call } = twin();
        const created = await answered(await local.fetch(root(local) + "/webhooks", write("POST", { name: "Example", url: "https://example.invalid/hook",
            webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID", triggerSource: [local.workspaceId] })));
        const [path, init] = closedRequest(row, local, created.data.id);
        const token = await page({ role: row.role }), before = structuredClone(local.state);
        const reply = await call(token, path, { ...init, headers: auth(token) });
        const { status, code, message, response } = row.userToken;
        // Of several faults in one body, Clockify names one at random.
        const same = reply.status === status && (status === 200 ? assert.deepEqual(reply.data, response) === undefined :
            reply.data.code === code && (row.differs?.includes("message") && status === 400 || JSON.stringify(row.body) === "{}" || reply.data.message === message));
        if (!same) wrong.push([index, row.role, row.operation, reply.status, reply.data?.message, "recorded", status, message]);
        assert.deepEqual(local.state, before, row.operation);
        assert.equal(local.requests.at(-1).role, row.role);
    }
    assert.deepEqual(wrong, []);
});

test("a user token gets no guessed answer for a missing scope or for a closed operation of a project manager", async () => {
    // Recorded with a user token, for the four roles that the workspace of the recording has.
    const all = twin(), none = twin({ manifest: { key: "example.tokens", scopes: [], components: [{ path: "/page" }] } });
    const manager = await all.call(await all.page({ role: "project_manager" }), root(all.local) + "/webhooks");
    assert.deepEqual([manager.status, manager.data.parameter], [501, "role"]);
    for (const role of ["owner", "member"]) {
        const reply = await none.call(await none.page({ role }), root(none.local) + "/user-groups");
        assert.equal(reply.status, 501, role);
        assert.match(reply.data.reason, /GROUP_READ/);
    }
    // No recording shows whether Clockify checks the plan or the add-on first.
    const free = twin({ plan: "FREE" });
    const field = await free.call(await free.page({ role: "owner" }), root(free.local) + "/custom-fields", { ...write("POST", { name: "Example", type: "TXT", entityType: "TIMEENTRY" }) });
    assert.deepEqual([field.status, field.data.parameter], [501, "plan"]);
    assert.equal((await none.call(none.local.authToken, root(none.local) + "/invoices")).status, 401);
});

test("a read without its scope gets the recorded answer for the installation token and for the user tokens of the owner and a member", async () => {
    const reads = life.scopes.filter(({ method, path }) => method === "GET" && path !== "/workspaces/{workspaceId}");
    const { local, page, call } = twin({ manifest: { key: "example.tokens", scopes: ["WORKSPACE_READ"], components: [{ path: "/page" }] } });
    const tokens = { installation: local.authToken, owner: await page({ role: "owner" }), member: await page({ role: "member" }) };
    assert.equal(reads.length, 27);
    for (const { token, path, status, code, message } of reads) {
        const reply = await call(tokens[token], path.replace("{workspaceId}", local.workspaceId));
        assert.deepEqual(reply, { status, data: { code, message: message.replace("<id>", local.addonId) } }, token + " " + path);
    }
    const other = await call(await page({ role: "admin" }), root(local) + "/tags");
    assert.deepEqual([other.status, other.data.parameter], [501, "header.X-Addon-Token"]);
});

test("the installation token works from the answer to INSTALLED until the add-on is switched off or removed, as recorded", async () => {
    let token, inside;
    const { local, call } = twin({ manifest: { key: "example.tokens", scopes: ["WORKSPACE_READ"] }, async handler(request) {
        token = (await request.json()).authToken ?? token;
        inside = await read();
        return new Response(null, { status: 204 });
    } });
    const read = async () => {
        const { status, data } = await call(token, root(local));
        return { status, ...(status === 401 && { code: data.code, message: data.message }) };
    };
    for (const { event, newStatus, calls } of life.lifecycle) {
        await local.sendLifecycle(event, event === "SETTINGS_UPDATED" ? { settings: [] } : { status: newStatus });
        const after = await read();
        for (const { when, afterMs: _afterMs, ...expected } of calls) assert.deepEqual(when === "before the answer" ? inside : after, expected, `${event} ${newStatus ?? ""} ${when}`);
    }
});

test("a token has no guessed answer after an INSTALLED that the add-on refused, and a user token has none while the add-on is inactive", async () => {
    const seen = [];
    const { local, call, exchange } = twin({ manifest: { key: "example.tokens", scopes: ["WORKSPACE_READ"], components: [{ path: "/page" }] }, handler(request) {
        seen.push(new URL(request.url).searchParams.get("auth_token"));
        return new Response(null, { status: 500 });
    } });
    const refused = async token => {
        const { status, data } = await call(token, root(local));
        return [status, data.parameter];
    };
    await local.sendComponent("/page", { role: "owner" });
    const [user] = seen, unknown = [501, "header.X-Addon-Token"];
    await local.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" });
    assert.deepEqual(await refused(user), unknown);
    assert.equal((await answered(await exchange(auth(local.authToken), local.userId))).data.code, 4017);
    await local.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
    assert.equal((await call(user, root(local))).status, 200);
    await local.sendLifecycle("INSTALLED");
    assert.deepEqual([await refused(user), await refused(local.authToken)], [unknown, unknown]);
});

/** A twin whose add-on answers INSTALLED when the test says so: `sent[n].answer(status)` for the call with the number n. Everything else gets 204. */
function installing({ webhooks = [], ...options } = {}) {
    const sent = [], pages = [];
    const { local, call, exchange } = twin({ manifest: { key: "example.tokens", scopes: ["WORKSPACE_READ", "TAG_WRITE"], components: [{ path: "/page" }], webhooks }, ...options, async handler(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith("/page")) pages.push(url.searchParams.get("auth_token"));
        if (!url.pathname.endsWith("/lifecycle/installed")) return new Response(null, { status: 204 });
        return new Response(null, { status: await new Promise(answer => { sent.push({ answer }); }) });
    } });
    /** Sends INSTALLED and waits until the add-on has it. `done` answers it with the status. */
    async function install() {
        const at = sent.length, sending = local.sendLifecycle("INSTALLED");
        while (sent.length === at) await setImmediate();
        return { token: local.authToken, async done(status) { sent[at].answer(status); await sending; } };
    }
    const page = async () => { await local.sendComponent("/page", { role: "owner" }); return pages.at(-1); };
    /** What a read with the token gets: the status, and the code of Clockify or the parameter that the twin names. */
    const read = async token => { const { status, data } = await call(token, root(local)); return [status, status === 501 ? data.parameter : status === 200 ? undefined : data.code]; };
    return { local, call, exchange, install, page, read };
}
const works = [200, undefined], notValid = [401, 4017], noRecording = [501, "header.X-Addon-Token"];

test("a token belongs to the installation that it was issued for: after a failed INSTALLED it stays without an answer when the next one succeeds", async () => {
    const { local, call, exchange, install, page, read } = installing();
    await local.sendLifecycle("DELETED");
    const first = await install();
    await first.done(500);
    const failed = [first.token, await page()], next = await install();
    await next.done(204);
    assert.notEqual(first.token, next.token);
    assert.deepEqual(await read(next.token), works);
    for (const token of failed) {
        assert.deepEqual(await read(token), noRecording);
        const tag = await call(token, root(local) + "/tags", { ...write("POST", { name: "Late" }), headers: auth(token) });
        assert.deepEqual([tag.status, tag.data.parameter], noRecording);
        assert.equal((await exchange(auth(token), local.userId)).status, 501);
    }
    assert.equal(local.state.tags.some(({ name }) => name === "Late"), false);
    assert.ok(local.unrecorded().some(({ reason }) => /an INSTALLED that the add-on did not answer with success/.test(reason)));
});

test("a token waits for the answer to every INSTALLED of its installation, and the last answer decides", async () => {
    const { local, install, read } = installing();
    for (const [one, two, end] of [[204, 204, works], [500, 204, works], [204, 500, noRecording]]) {
        const first = await install(), second = await install();
        assert.equal(first.token, second.token);
        assert.deepEqual(await read(local.authToken), notValid);
        await first.done(one);
        assert.deepEqual(await read(local.authToken), notValid, `${one}, and the second call is open`);
        await second.done(two);
        assert.deepEqual(await read(local.authToken), end, `${one}, then ${two}`);
    }
});

// Add-ons depend on this answer, so it stays although its only recording is held out: a job that starts on INSTALLED, or while the add-on is
// switched off, asks again as long as it gets code 4017, and any other refusal ends it.
test("a job that waits while its installation token gets code 4017 finishes once the add-on is active", async () => {
    const { local, call, install } = installing();
    async function job(token) {
        for (let waits = 0; ; waits++) {
            const { status, data } = await call(token, root(local));
            if (status === 200) return waits;
            assert.deepEqual([status, data.code], notValid);
            await setImmediate();
        }
    }
    const started = await install(), first = job(started.token);
    await setImmediate();
    await started.done(204);
    assert.ok(await first > 0, "The job started before the answer to INSTALLED.");
    await local.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" });
    const second = job(local.authToken);
    await setImmediate();
    await local.sendLifecycle("STATUS_CHANGED", { status: "ACTIVE" });
    assert.ok(await second > 0, "The job started while the add-on was inactive.");
});

test("the answer to INSTALLED does not undo an INACTIVE that went out after the call", async () => {
    for (const removed of [false, true]) {
        const { local, install, read } = installing(), change = status => local.sendLifecycle("STATUS_CHANGED", { status });
        if (removed) await local.sendLifecycle("DELETED");
        const call = await install();
        await change("INACTIVE");
        await call.done(204);
        assert.deepEqual(await read(local.authToken), notValid, `removed before: ${removed}`);
        await change("ACTIVE");
        assert.deepEqual(await read(local.authToken), works);
        // An ACTIVE that follows the INACTIVE counts, and so does an INSTALLED that was sent after it.
        const again = await install();
        await change("INACTIVE");
        await change("ACTIVE");
        await again.done(204);
        assert.deepEqual(await read(local.authToken), works);
        const older = await install();
        await change("INACTIVE");
        const newer = await install();
        await newer.done(204);
        await older.done(204);
        assert.deepEqual(await read(local.authToken), works);
    }
});

test("after a removal the installation token gets the recorded refusal, and a user token gets no guessed one", async () => {
    const { local, install, page, read } = installing(), token = local.authToken, viewer = await page();
    assert.deepEqual([await read(token), await read(viewer)], [works, works]);
    await local.sendLifecycle("DELETED");
    assert.deepEqual([await read(token), await read(viewer)], [notValid, noRecording]);
    await (await install()).done(204);
    assert.deepEqual([await read(token), await read(viewer), await read(local.authToken), await read(await page())], [notValid, noRecording, works, works]);
});

test("a removal ends the token of an installation whose INSTALLED failed", async () => {
    const { local, install, page, read } = installing(), failed = await install();
    await failed.done(500);
    const viewer = await page();
    await local.sendLifecycle("DELETED");
    // Whatever the token could do after the failure, it can do nothing now.
    assert.deepEqual([await read(failed.token), await read(viewer)], [notValid, noRecording]);
});

test("an add-on whose new installation token expired before the answer to INSTALLED stays removed", async () => {
    const { local, install, page, read } = installing({ tokenTtlSeconds: 60 });
    await local.sendLifecycle("DELETED");
    const next = await install();
    await local.advance(50_000);
    const viewer = await page();
    await local.advance(20_000);
    await next.done(204);
    // The page token has 40 seconds left.
    assert.deepEqual([await read(next.token), await read(viewer)], [notValid, noRecording]);
});

const newTag = { event: "NEW_TAG", path: "/tags" };
/** What a person makes in Clockify's app. */
const post = (host, path, name) => host.fetch(root(host) + path, { ...write("POST", { name }), headers: { "Content-Type": "application/json", "X-Api-Key": "local" } });
const tag = (host, name) => post(host, "/tags", name);
/** What unrecorded() says about deliveries. */
const notes = host => host.unrecorded().map(({ event, change, reason }) => [event, change, reason]);

test("unrecorded() names a delivery that is due when the add-on takes none", async () => {
    const lost = when => "No recording shows what Clockify does with a delivery that is due " + when + ". The twin cancelled it.";
    for (const [events, expected] of [
        [["INACTIVE", "ACTIVE"], []],
        [["INACTIVE"], [["NEW_TAG", "STATUS_CHANGED", lost("while the add-on is inactive")]]],
        [["DELETED"], [["NEW_TAG", "DELETED", lost("after the add-on was removed")]]],
        [["DELETED", "INSTALLED"], [["NEW_TAG", "DELETED", lost("after the add-on was removed")]]],
    ]) {
        const { local } = twin({ manifest: { key: "example.tokens", scopes: ["TAG_WRITE"], webhooks: [newTag] },
            handler: ({ url }) => new Response(null, { status: url.endsWith(newTag.path) ? 503 : 204 }) });
        await tag(local, "One");
        for (const event of events) await (event.endsWith("ACTIVE") ? local.sendLifecycle("STATUS_CHANGED", { status: event }) : local.sendLifecycle(event));
        await local.advance(60_000);
        assert.deepEqual([local.events[0].status === "CANCELLED", notes(local)], [expected.length > 0, expected], events.join(", "));
    }
});

test("unrecorded() names each event of a change while the add-on is not both installed and active", async () => {
    const { local, install } = installing({ webhooks: [newTag] });
    /** Makes a tag: the number of events that the twin sent, and what unrecorded() says about it. */
    async function made(name) {
        const sent = local.events.length, known = notes(local).length;
        await tag(local, name);
        return [local.events.length - sent, notes(local).slice(known)];
    }
    const noted = (when, sent) => [sent ? 1 : 0, [["NEW_TAG", "tags.create", `No recording shows an event ${when}. The twin sent ${sent ? "it" : "none"}.`]]];
    const first = await install();
    assert.deepEqual(await made("One"), noted("while the add-on handles INSTALLED", true));
    await first.done(500);
    assert.deepEqual(await made("Two"), noted("after an INSTALLED that the add-on did not answer with success", true));
    await (await install()).done(204);
    assert.deepEqual(await made("Three"), [1, []]);
    await local.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" });
    assert.deepEqual(await made("Four"), noted("while the add-on is inactive", false));
    await local.sendLifecycle("DELETED");
    assert.deepEqual(await made("Five"), noted("after the add-on was removed", false));
    const second = await install();
    assert.deepEqual(await made("Six"), noted("while the add-on handles INSTALLED", false));
    await second.done(204);
    assert.deepEqual(await made("Seven"), [1, []]);
});

test("unrecorded() names a change whose events no recording shows also while the add-on is inactive, and after it was removed", async () => {
    for (const [event, payload] of [["STATUS_CHANGED", { status: "INACTIVE" }], ["DELETED"]]) {
        const { local } = twin({ manifest: { key: "example.tokens", scopes: ["TAG_WRITE"], webhooks: [newTag] }, handler: () => new Response(null, { status: 204 }) });
        await local.sendLifecycle(event, payload);
        assert.equal((await post(local, "/expenses/categories", "Travel")).status, 201);
        assert.deepEqual(notes(local), [[null, "expenseCategories.create", "No recording shows which events this change raises. The twin sent none."]], event);
    }
});

test("the exchange gives two credentials and a malformed ID their recorded answers", async () => {
    const { local, page, exchange } = twin(), member = local.state.users.find(user => user.id === local.fixtures.otherUserId), key = { "X-Api-Key": "local" };
    const [installationAndKey, userAndKey, upperCase, notHexadecimal] = closed.exchange.slice(4).map(({ status, body }) => ({ status, data: JSON.parse(body) }));
    const ask = async (token, id, more) => answered(await exchange({ ...auth(token), ...more }, id));
    assert.deepEqual(await ask(local.authToken, member.id, key), installationAndKey);
    assert.deepEqual(await ask(await page({ user: member.id }), member.id, key), userAndKey);
    // An ID with a letter, so that upper case makes another text of it.
    member.id = "0000000000000000000000b2";
    assert.deepEqual(await ask(local.authToken, member.id.toUpperCase()), upperCase);
    assert.deepEqual(await ask(local.authToken, "z".repeat(24)), notHexadecimal);
    const { status, data } = await ask(local.authToken, "xy".repeat(12));
    assert.deepEqual([status, data.parameter], [501, "path.userId"]);
});

test("a viewer whose seed record names no role is refused with the way to name one", async () => {
    const { local, page } = twin();
    const member = local.state.users.find(user => user.id === local.fixtures.otherUserId);
    delete member.roles;
    await assert.rejects(async () => page({ user: member.id }), /roles: \[\] for a member/);
});

// spec/evidence/recordings/live-addon-own-entries.json row 10.
test("the installation token lists no time entries of the add-on's own user, and another credential gets a 501", async () => {
    for (const decisions of ["recorded", "model"]) {
        const { local, call, page } = twin({ decisions });
        const path = `/workspaces/${local.workspaceId}/user/${local.addonUserId}/time-entries?page-size=200`;
        assert.deepEqual(await call(local.authToken, path), { status: 200, data: [] }, decisions);
        const viewer = await call(await page({ role: "owner" }), path);
        assert.deepEqual([viewer.status, viewer.data.code, viewer.data.parameter], [501, "emulator_unknown", "path.userId"], decisions);
        assert.match(viewer.data.message, /entries of the add-on's own user/);
    }
});

// spec/evidence/recordings/live-addon-own-timer.json row 11.
test("the installation token starts no timer for the add-on's own user", async () => {
    for (const decisions of ["recorded", "model"]) {
        const { local, call, page } = twin({ decisions });
        const start = new Date(local.now()).toISOString().slice(0, 19) + "Z";
        const send = (token, user, more) => call(token, `/workspaces/${local.workspaceId}/user/${user}/time-entries`, { method: "POST",
            body: JSON.stringify({ start, projectId: local.fixtures.projects.public.id, description: "zz-live-timer", ...more }) });
        const before = local.state.entries.length;
        assert.deepEqual(await send(local.authToken, local.addonUserId), { status: 403, data: { message: "Access Denied", code: 501 } }, decisions);
        assert.deepEqual(await send(local.authToken, absentId), { status: 400, data: { message: "User doesn't belong to Workspace", code: 501 } }, decisions);
        // No recording has an entry with an end, a wrong value or another credential for this user.
        for (const reply of [await send(local.authToken, local.addonUserId, { end: start }), await send(local.authToken, local.addonUserId, { projectId: absentId }),
            await send(await page({ role: "owner" }), local.addonUserId)]) {
            assert.deepEqual([reply.status, reply.data.code, reply.data.parameter], [501, "emulator_unknown", "path.userId"], decisions);
            assert.match(reply.data.message, /timer for the add-on's own user/);
        }
        assert.equal(local.state.entries.length, before, decisions);
    }
});

test("the stop of a timer of the add-on's own user gets a 501, and an unknown person the recorded refusal", async () => {
    for (const decisions of ["recorded", "model"]) {
        const { local, call } = twin({ decisions });
        const stop = (user) => call(local.authToken, `/workspaces/${local.workspaceId}/user/${user}/time-entries`, { method: "PATCH", body: JSON.stringify({ end: new Date(local.now()).toISOString().slice(0, 19) + "Z" }) });
        const own = await stop(local.addonUserId);
        assert.deepEqual([own.status, own.data.code, own.data.parameter], [501, "emulator_unknown", "path.userId"], decisions);
        assert.match(own.data.message, /timer of the add-on's own user/);
        assert.deepEqual([(await stop(absentId)).status, (await stop(local.userId)).status], [400, 404], decisions);
    }
});

test("the installation token gets the recorded answer of each operation that means the caller", async () => {
    const { local, call } = twin({ decisions: "model" });
    const people = { ...recording.people, "add-on user": "000000000000000000000007" };
    const ids = { "000000000000000000000001": local.workspaceId, [people.owner]: local.userId, [people.member]: local.fixtures.otherUserId,
        [people["add-on user"]]: local.addonUserId, "000000000000000000000009": local.fixtures.projects.public.id,
        "000000000000000000000024": local.fixtures.entries.own.id, "000000000000000000000041": absentId };
    const fill = value => JSON.parse(JSON.stringify(value).replace(/0{22}\d\d/g, id => ids[id] ?? id));
    // The redaction of the recording leaves these bodies empty. The probe sends them.
    const sent = { "approvals.updateStatus": { state: "APPROVED" },
        "timeOff.submit": { note: "", timeOffPeriod: { period: { start: "2024-02-06T00:00:00Z", end: "2024-02-06T23:59:59Z" } } } };
    for (const row of recording.installation) {
        const body = sent[row.operation] ?? (row.body && fill(row.body));
        const query = row.query ? "?" + new URLSearchParams(row.query) : "";
        const reply = await call(local.authToken, fill(row.path) + query, { method: row.method, ...(body && { body: JSON.stringify(body) }) });
        // The test above: the twin takes no rule from this recording alone.
        if (row.method === "PATCH" && fill(row.path).endsWith("/user/" + local.addonUserId + "/time-entries")) continue;
        assert.equal(reply.status, row.status, row.operation + ", " + row.case + ": " + JSON.stringify(reply.data));
        if (row.status >= 400) {
            assert.deepEqual(reply.data, row.message === undefined ? null : { code: row.code, message: row.message
                .replace("<workspace>", local.workspaceId).replace("<add-on user>", local.addonUserId) }, row.case);
        } else if (row.response?.userId) assert.equal(reply.data.userId, fill(row.response.userId), row.case);
    }
});

test("the exchange answers 501 for each request that no recording holds", async () => {
    const { local, page, exchange } = twin();
    const member = local.fixtures.otherUserId, token = local.authToken;
    const unknown = async (reply, reason) => {
        const { status, data } = await answered(reply);
        assert.equal(status, 501, String(reason));
        assert.match(data.reason, reason);
    };
    await unknown(await exchange(auth(await page({ role: "project_manager" })), member), /project_manager/);
    const own = await (await exchange(auth(token), local.addonUserId)).text();
    await unknown(await exchange(auth(own), member), /add-on's own user/);
    delete local.state.users.find(user => user.id === member).roles;
    await unknown(await exchange(auth(token), member), /known role/);
    await unknown(await local.fetch(apiRoot + "/addon/user/" + member + "/token", { headers: auth(token) }), /No operation/);
});

test("an expired-token environment also refuses the exchange", async () => {
    const { local, exchange } = twin();
    local.configure({ token: "expired" });
    assert.equal((await exchange(auth(local.authToken), local.fixtures.otherUserId)).status, 401);
});

test("a project manager's user token gets no guessed expense list", async () => {
    const { local, page, call } = twin();
    const reply = await call(await page({ role: "project_manager" }), root(local) + "/expenses");
    assert.deepEqual([reply.status, reply.data.parameter], [501, "role"]);
});

test("all tokens of one add-on share one request budget, and a person's API key has its own", async () => {
    const { local, page, call } = twin({ rateLimit: { limit: 2, windowMs: 60_000 } });
    const tags = root(local) + "/tags";
    const statuses = [];
    for (const token of [await page({ role: "admin" }), await page({ role: "member" }), local.authToken]) statuses.push((await call(token, tags)).status);
    assert.deepEqual(statuses, [200, 200, 429]);
    assert.equal((await local.asRole("member").fetch(tags)).status, 200);
});

test("a token's request leaves a caller that the test bound with asUser as it was", async () => {
    const { local, page, call } = twin();
    const caller = local.asUser(local.fixtures.otherUserId, { settings: { ...emulatorSettings(), onlyAdminsCreateTag: true } });
    assert.equal((await call(await page({ user: local.fixtures.otherUserId }), root(local) + "/tags")).status, 200);
    assert.equal((await caller.fetch(root(local) + "/tags")).status, 200);
});

test("a token that Clockify did not sign reads the recorded text on every route", async () => {
    const { local, call } = twin();
    const recorded = JSON.parse(recording.exchange.find(row => row.case.startsWith("a token that Clockify did not sign")).body);
    assert.deepEqual(await call("e30.e30.e30", root(local) + "/tags"), { status: 401, data: recorded });
});

test("the act() calls that a 501 about the people of a workspace names do what it says", async () => {
    const local = emulateAddon({ manifest: { key: "ex.people", scopes: ["USER_READ"] }, handler: () => new Response() }), names = () => local.state.users.map(({ name }) => name);
    const reason = async (method, path, body) => (await (await local.fetch(`/workspaces/${local.workspaceId}${path}`, { method, body: body && JSON.stringify(body) })).json()).reason;
    assert.match(await reason("POST", "/users", { email: "new@example.invalid" }), /act\("workspaces\.addUser", \{ emails \}\)/);
    await local.act("workspaces.addUser", { emails: ["new@example.invalid"] });
    assert.match(await reason("POST", "/limited-users", { users: [{ name: "Limited" }] }), /act\("workspaces\.addLimitedUsers", \{ names \}\)/);
    await local.act("workspaces.addLimitedUsers", { names: ["Limited"] });
    assert.deepEqual(names().slice(-2), ["new", "Limited"]);
    assert.match(await reason("DELETE", "/users/" + local.fixtures.otherUserId), /act\("workspaces\.removeMember", \{ userId \}\)/);
    await local.act("workspaces.removeMember", { userId: local.fixtures.otherUserId });
    assert.equal(local.state.users.some(({ id }) => id === local.fixtures.otherUserId), false);
});

test("a rate that an admin writes with a user token is stored for everybody, on each request", async () => {
    const { local, page, call } = twin();
    const token = await page({ role: "admin" });
    for (const amount of [111, 222]) {
        assert.equal((await call(token, root(local) + "/hourly-rate", { method: "PUT", body: JSON.stringify({ amount }) })).status, 200);
        assert.equal((await call(token, root(local))).data.hourlyRate.amount, amount);
        assert.equal((await answered(await local.fetch(root(local)))).data.hourlyRate.amount, amount);
    }
});
