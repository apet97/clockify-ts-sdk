// Who a request with an add-on token acts as. Every expected answer comes from the two recordings of
// scripts/live/addon-user-token-probe.mjs, not from the twin.
import assert from "node:assert/strict";
import test from "node:test";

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
        .replace(/(time-entries\/)\d{24}$/, "$1" + entry).replace(/(approval-requests\/)\d{24}$/, "$1" + absentId);
    const query = row.query ? "?" + new URLSearchParams(fill(row.query)) : "";
    // The redaction of the recording leaves out the state of an approval and the filter of a shared report.
    const body = row.operation === "approvals.updateStatus" ? { state: "APPROVED" } : row.body && fill(row.body);
    return [path + query, { method: row.method, ...(body && { body: JSON.stringify(body) }) }];
}

// Recorded answers that the twin does not hold, for a person's API key either. A row leaves this list when the twin learns it.
const open = new Set(["owner reports.summary", "admin reports.summary", "admin timeEntries.update", "team_manager timeEntries.update",
    "member timeEntries.update", "team_manager projects.create", "member approvals.updateStatus"]);

test("a user token gets the recorded answer of each compared operation, and the answer of its person's API key where both are the same", async () => {
    const worlds = new Map();
    const world = (role, credential) => {
        const name = role + " " + credential;
        if (!worlds.has(name)) {
            const made = twin({ decisions: "model", settings: { ...emulatorSettings(),
                onlyAdminsCreateProject: recording.context.workspaceSettings.onlyAdminsCreateProject } });
            const ids = { owner: made.local.userId, member: made.local.fixtures.otherUserId };
            ids[role] ??= made.local.asRole(role).userId;
            worlds.set(name, { ...made, ids });
        }
        return worlds.get(name);
    };
    const wrong = [], unanswered = new Set();
    for (const { people, comparisons } of [recording, expenseRecording]) {
        for (const row of comparisons.filter(({ operation }) => operation !== "sharedReports.create" && operation !== "expenses.get")) {
            const name = row.role + " " + row.operation;
            const got = {};
            for (const credential of ["apiKey", "userToken"]) {
                const { local, page, ids } = world(row.role, credential);
                const [path, init] = requestOf(row, people, ids, local);
                // The recorded entry already belonged to the project that the update names.
                const { own, other } = local.fixtures.entries, project = row.operation === "timeEntries.update" ? local.fixtures.projects.public.id : null;
                for (const entry of local.state.entries) if ([own.id, other.id].includes(entry.id)) entry.projectId = project;
                const reply = await answered(credential === "apiKey" ? await local.asRole(row.role).fetch(path, init) :
                    await local.fetch(path, { ...init, headers: auth(await page({ user: ids[row.role] })) }));
                const { status, code, message } = row[credential];
                got[credential] = reply.data?.code === "emulator_unknown" ? "open" : reply;
                if (got[credential] === "open") unanswered.add(name);
                else if (reply.status !== status || (status >= 400 && status !== 404 && (reply.data.code !== code || reply.data.message !== message))) {
                    wrong.push([name, credential, reply.status, reply.data?.message, "recorded", status, message]);
                }
            }
            if (row.equal && (got.apiKey === "open") !== (got.userToken === "open")) wrong.push([name, "one credential is answered, the other is not", got.apiKey, got.userToken]);
            if (row.equal && row.method === "GET" && got.apiKey !== "open") assert.deepEqual(got.userToken, got.apiKey, name);
        }
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual([...unanswered].filter(name => !open.has(name)), []);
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
