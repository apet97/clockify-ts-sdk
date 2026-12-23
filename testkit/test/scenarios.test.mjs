import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parse } from "yaml";

import { createClockifyEmulator } from "../emulator.mjs";
import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, MOCK_ROLES } from "../mock-clockify-server.mjs";
import { lockProfile, roleMatrix } from "../fixtures.mjs";
import { seedWorkspace } from "../scenarios.mjs";

async function serve(t, mock) {
    t.after(() => mock.close());
    const base = await mock.listen();
    const url = base + "/workspaces/" + mock.workspaceId;
    const send = async (route, method = "GET", body) => {
        const response = await fetch(url + route, {
            method,
            ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
        });
        return { status: response.status, body: response.status === 204 ? null : await response.json() };
    };
    const get = async (route) => {
        const result = await send(route);
        assert.equal(result.status, 200, route);
        return result.body;
    };
    return { send, get, entries: "/user/" + mock.userId + "/time-entries" };
}

const before = { description: "Before lock", start: "2026-01-15T10:00:00Z", end: "2026-01-15T10:01:00Z" };
const after = { description: "After lock", start: "2026-12-14T08:00:00Z", end: "2026-12-14T08:01:00Z" };

test("measured scenarios return complete recorded settings without unrelated historical or private defaults", async (t) => {
    for (const scenario of ["locked", "archived", "required-custom-fields"]) {
        const mock = seedWorkspace({ role: "member", scenarios: [scenario] });
        const { get } = await serve(t, mock);
        const expected = scenario === "locked" ? lockProfile : { ...lockProfile, lockTimeEntries: null };
        assert.deepEqual((await get("")).workspaceSettings, expected);
    }
});

test("each role code that the twin answers is one of the recorded codes of the SDK's type", async () => {
    const spec = parse(readFileSync(new URL("../../spec/corrected/clockify.corrected.openapi.yaml", import.meta.url), "utf8"));
    const codes = spec.components.schemas.UserRoleDtoV1.properties.role.enum;
    for (const role of MOCK_ROLES) {
        const twin = createClockifyEmulator({ role });
        // A bound actor adds a roster member for its role.
        for (const other of MOCK_ROLES) if (other !== "owner") twin.asRole(other);
        const reply = await twin.fetch("/workspaces/" + twin.workspaceId + "/users?include-roles=true");
        assert.equal(reply.status, 200);
        const answered = (await reply.json()).flatMap(user => user.roles.map(binding => binding.role));
        assert.deepEqual(answered.filter(code => !codes.includes(code)), [], role);
    }
});

for (const role of MOCK_ROLES) {
    test(role + " selects the measured invoice outcome and its own role fixture", async (t) => {
        const mock = seedWorkspace({ scenarios: [role] });
        const { get, send } = await serve(t, mock);
        const me = (await get("/users?include-roles=true")).find((user) => user.id === mock.userId);
        const expected = role === "owner" ? ["WORKSPACE_OWN", "WORKSPACE_ADMIN"] : role === "member" ? [] : [role.toUpperCase()];
        assert.deepEqual(me.roles.map((item) => item.role), expected);
        assert.equal((await send("/invoices")).status, role === "owner" ? 200 : 403);
    });

    test(role + " gets the recorded create outcomes on each side of the fixed lock", async (t) => {
        const mock = seedWorkspace({ role, scenarios: ["locked"] });
        const { get, send, entries } = await serve(t, mock);
        const { workspaceSettings } = await get("");
        assert.equal(workspaceSettings.lockTimeEntries, "2026-12-12T08:00:00Z");
        assert.equal(workspaceSettings.lockTimeZone, "America/Los_Angeles");
        const initial = await get(entries + "?description=cutoff");
        assert.deepEqual(initial.map((entry) => entry.isLocked), [false, true]);
        const count = mock.state.entries.length;
        for (const fields of [{}, { projectId: FX.projects.public.id }]) {
            const result = await send("/time-entries", "POST", { ...before, ...fields });
            assert.equal(result.status, role === "owner" ? 201 : 403);
            if (role === "owner") assert.equal(result.body.isLocked, true);
            else assert.equal(result.body.code, 1003);
        }
        assert.equal(mock.state.entries.length, count + (role === "owner" ? 2 : 0));
        const allowed = await send("/time-entries", "POST", after);
        assert.equal(allowed.status, 201);
        assert.equal(allowed.body.isLocked, false);
    });

    test(role + " rejects the measured omission with and without an active public project", async (t) => {
        const mock = seedWorkspace({ role, scenarios: ["required-custom-fields"] });
        const { get, send } = await serve(t, mock);
        const count = mock.state.entries.length;
        if (role === "owner") {
            const [field] = await get("/projects/" + FX.projects.public.id + "/custom-fields");
            assert.equal(field.required, true);
        }
        for (const fields of [{}, { projectId: FX.projects.public.id }]) {
            const result = await send("/time-entries", "POST", { ...before, ...fields });
            assert.equal(result.status, 400);
            assert.equal(result.body.code, 501);
        }
        assert.equal(mock.state.entries.length, count);
    });

    test(role + " can distinguish active and archived fixtures and attempt a completed entry", async (t) => {
        const mock = seedWorkspace({ role, scenarios: ["archived"] });
        const { get, send } = await serve(t, mock);
        const [archived] = await get("/projects?archived=true");
        assert.equal(archived.name, "Archived Project");
        assert.ok((await get("/projects?archived=false")).every((project) => project.id !== archived.id));
        assert.equal((await get("/clients?archived=true"))[0].name, "Archived Client");
        assert.equal((await get("/tags?archived=true"))[0].name, "Archived Tag");
        const result = await send("/time-entries", "POST", { ...before, projectId: archived.id });
        assert.equal(result.status, role === "owner" ? 201 : 400);
        if (role !== "owner") assert.equal(result.body.code, 501);
    });
}

test("the legacy mock and historical profile a keep their original entry behavior", async (t) => {
    for (const mock of [createMockClockifyServer({ roleProfile: { role: "member", matrix: roleMatrix } }), seedWorkspace({ role: "member" })]) {
        const { send } = await serve(t, mock);
        assert.equal((await send("/time-entries", "POST", before)).status, 400);
        assert.equal((await send("/time-entries", "POST", { ...before, projectId: FX.projects.public.id })).status, 201);
    }
});

test("DST includes both a skipped and a repeated hour in Los Angeles", async (t) => {
    const mock = seedWorkspace({ scenarios: ["dst"] });
    const { get, entries } = await serve(t, mock);
    const me = (await get("/users")).find((user) => user.id === mock.userId);
    assert.equal(me.settings.timeZone, "America/Los_Angeles");
    const format = new Intl.DateTimeFormat("en-GB", { timeZone: me.settings.timeZone, hour: "2-digit", minute: "2-digit" });
    const rows = await get(entries + "?description=DST");
    assert.deepEqual(rows.map(({ timeInterval: { start, end, duration } }) => [
        format.format(new Date(start)), format.format(new Date(end)), duration,
    ]), [["01:30", "01:30", "PT1H"], ["01:30", "04:30", "PT2H"]]);
});

test("a member's approved entry remains readable and separate from a date lock", async (t) => {
    const mock = seedWorkspace({ role: "member", scenarios: ["approved"] });
    const { get, send } = await serve(t, mock);
    const route = "/time-entries/" + FX.entries.own.id;
    const original = await get(route);
    assert.equal(original.isLocked, false);
    const body = { ...original.timeInterval, projectId: original.projectId, description: "Changed" };
    for (const method of ["PUT", "DELETE"]) {
        const denied = await send(route, method, method === "PUT" ? body : undefined);
        assert.equal(denied.status, 403);
        assert.equal(denied.body.code, 4005);
    }
    assert.deepEqual(await get(route), original);
});

test("the currency fixtures link client currencies to separate rates", async (t) => {
    const mock = seedWorkspace({ scenarios: ["multiple-currencies"] });
    const { get, entries } = await serve(t, mock);
    const { currencies } = await get("");
    assert.deepEqual(currencies.map((item) => item.code), ["USD", "EUR"]);
    const clients = await get("/clients");
    const rates = {};
    for (const entry of await get(entries + "?description=Currency&hydrated=true")) {
        const client = clients.find((row) => row.id === entry.project.clientId);
        const currency = currencies.find((row) => row.id === client.currencyId);
        assert.equal(entry.hourlyRate.currency, currency.code);
        rates[currency.code] = entry.hourlyRate.amount;
    }
    assert.deepEqual(rates, { USD: 10_000, EUR: 7_500 });
});

test("the required custom field is discoverable and has an example value", async (t) => {
    const mock = seedWorkspace({ scenarios: ["required-custom-fields"] });
    const { get } = await serve(t, mock);
    const [field] = await get("/custom-fields");
    assert.equal(field.required, true);
    assert.equal(field.entityType, "TIMEENTRY");
    const own = await get("/time-entries/" + FX.entries.own.id);
    assert.equal(own.customFieldValues.find((item) => item.customFieldId === field.id).value, "Sample");
});

test("composed scenarios and appended records are repeatable and independent", async (t) => {
    const seed = { projects: [{ name: "Custom" }], entries: [{ description: "Added", timeInterval: { start: after.start, end: after.end } }] };
    const options = {
        workspaceId: "000000000000000000000901", userId: "000000000000000000000902", now: "2027-01-15",
        scenarios: ["dst", "locked", "approved", "multiple-currencies", "archived", "required-custom-fields"], seed,
    };
    const one = seedWorkspace(options);
    const two = seedWorkspace(options);
    t.after(() => two.close());
    assert.deepEqual(one.state, two.state);
    const { get, entries } = await serve(t, one);
    assert.equal((await get("")).id, options.workspaceId);
    const [eur] = await get(entries + "?description=Currency%20EUR&hydrated=true");
    const activeClients = await get("/clients?archived=false");
    assert.equal(activeClients.find((row) => row.id === eur.project.clientId)?.name, "Euro client");
    const project = (await get("/projects?name=Custom"))[0];
    assert.match(project.id, /^[a-f\d]{24}$/);
    assert.equal(project.workspaceId, options.workspaceId);
    seed.entries[0].timeInterval.start = "changed";
    two.state.entries.at(-1).timeInterval.start = "changed again";
    assert.equal((await get(entries + "?description=Added"))[0].timeInterval.start, after.start);
    assert.equal((await get("/time-entries/" + FX.entries.own.id)).timeInterval.start, "2027-01-14T09:00:00Z");
    assert.equal((await get("/approval-requests?status=APPROVED"))[0].approvalRequest.owner.userId, options.userId);
});

test("profile selection preserves historical role-specific switches", async (t) => {
    const { send } = await serve(t, seedWorkspace({ role: "member", profile: "c" }));
    assert.equal((await send("/projects", "POST", { name: "New project" })).status, 403);
});

test("invalid or ambiguous setup fails before starting a listener", () => {
    for (const options of [
        { scenarios: ["missing"] }, { scenarios: ["owner", "member"] }, { role: "member", scenarios: ["project_manager"] },
        { role: "invented" }, { profile: "unknown" }, { now: "2026-12-01T11:00" }, { now: "2026-02-30" },
        { userId: FX.otherUserId }, { workspaceId: null }, { userId: "" },
        { seed: { projects: [{ id: FX.projects.joined.id }] } }, { seed: { extra: [] } },
        { seed: { entries: [{ description: "No start" }] } }, { seed: { clients: [{ workspaceId: "another" }] } },
    ]) assert.throws(() => seedWorkspace(options));
});

test("removed fixtures cannot masquerade as successful project, task or time-entry reads", async (t) => {
    const mock = seedWorkspace();
    const { send } = await serve(t, mock);
    const project = "/projects/" + FX.projects.joined.id;
    const entry = "/time-entries/" + FX.entries.own.id;
    assert.equal((await send(entry, "DELETE")).status, 204);
    assert.equal((await send(project, "DELETE")).status, 200);
    for (const path of [entry, project, project + "/tasks", project + "/tasks/" + FX.tasks.joined.id, project + "/custom-fields"]) {
        assert.equal((await send(path)).body.code, "not_found",
            "the mock's unknown-route signal, not evidence for a Clockify status after deletion");
        assert.equal(mock.requests.at(-1).case, null);
    }
});

test("below owner, the lock date also refuses the change, the move, the copy and the deletion of an own entry", async (t) => {
    // capabilities-sweep-locks-fixed-20261215210326909.json rows 239, 241, 244, 246 and 248 (member), and the same rows of the two manager roles.
    const old = { start: "2026-01-15T10:00:00Z", end: "2026-01-15T10:01:00Z" };
    for (const lockSchedule of [undefined, "weekly"]) for (const role of ["member", "project_manager", "team_manager", "owner"]) {
        const mock = seedWorkspace({ role, scenarios: ["locked"], lockSchedule, seed: { entries: [{ description: "Seeded", timeInterval: old }] } });
        const { send, entries } = await serve(t, mock);
        const [locked, open, seeded] = ["Before cutoff", "After cutoff", "Seeded"].map((text) => mock.state.entries.find((row) => row.description === text));
        const time = ({ timeInterval: { start, end }, projectId }) => ({ start, end, projectId, description: "Changed" });
        const requests = [
            ["/time-entries/" + locked.id, "PUT", time(locked)], ["/time-entries/" + open.id, "PUT", { ...time(open), ...old }], ["/time-entries/" + seeded.id, "PUT", time(seeded)],
            [entries + "/" + locked.id + "/duplicate", "POST"], [entries, "PUT", [{ id: open.id, ...time(open) }, { id: locked.id, ...time(locked) }]], [entries, "PUT", [{ id: open.id, ...time(open), ...old }]],
            [entries + "?time-entry-ids=" + open.id + "," + locked.id, "DELETE"], ["/time-entries/" + locked.id, "DELETE"], ["/time-entries/" + seeded.id, "DELETE"],
        ];
        const kept = structuredClone(mock.state.entries);
        for (const [route, method, body] of requests) {
            const reply = await send(route, method, body), what = [role, lockSchedule, method, route].join(" ");
            if (role === "owner") {
                assert.ok(reply.status < 300 || reply.status === 404, what + " " + reply.status);
                continue;
            }
            assert.deepEqual(reply, { status: 403, body: { code: 1003, message: "Can't edit locked time entry." } }, what);
            assert.deepEqual(mock.state.entries, kept, what);
        }
        if (role !== "owner") assert.equal((await send("/time-entries/" + open.id, "PUT", time(open))).status, 200);
    }
});

test("below owner, a timer that started before the lock date cannot be stopped", async (t) => {
    const mock = seedWorkspace({ role: "member", scenarios: ["locked"], seed: { entries: [{ description: "Running", timeInterval: { start: "2026-01-15T10:00:00Z", end: null } }] } });
    const { send, entries } = await serve(t, mock);
    const reply = await send(entries, "PATCH", { end: "2026-01-15T11:00:00Z" });
    assert.deepEqual([reply.status, reply.body.code], [403, 1003]);
    assert.equal(mock.state.entries.at(-1).timeInterval.end, null);
});

test("an entry that the owner moves over the lock date is locked by its new start", async (t) => {
    // live-settings-lock.json rows 125 and 129: an entry that leaves the locked time is no longer locked.
    const mock = seedWorkspace({ role: "owner", scenarios: ["locked"] }), { send } = await serve(t, mock);
    const [locked, open] = ["Before cutoff", "After cutoff"].map((text) => mock.state.entries.find((row) => row.description === text));
    const times = [locked, open].map(({ timeInterval: { start, end } }) => ({ start, end }));
    assert.deepEqual([locked.isLocked, open.isLocked], [true, false]);
    assert.equal((await send("/time-entries/" + locked.id, "PUT", times[1])).body.isLocked, false);
    assert.equal((await send("/time-entries/" + open.id, "PUT", times[0])).body.isLocked, true);
});
