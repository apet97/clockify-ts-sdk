import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { createClockifyLag } from "../lag.js";
import { MemoryPlanJournal, type WorkspaceChange } from "../plan.js";

const lag = createClockifyLag({ scale: 0 });

type Twin = ReturnType<typeof createClockifyEmulator>;

/** The first write of this method loses its answer, or never arrives. `stores` then writes what a recording shows that Clockify keeps. */
function lost(method: "POST" | "PUT", stores?: (local: Twin) => void, arrives = true) {
    const local = createClockifyEmulator({ rateLimit: false });
    const sent: number[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.method !== method || sent.length > 0) {
            const response = await local.fetch(request);
            if (request.method === method) sent.push(response.status);
            return response;
        }
        sent.push(arrives ? (await local.fetch(request)).status : 0);
        stores?.(local);
        throw new TypeError("fetch failed");
    };
    const workspace = (send: typeof globalThis.fetch) => createClockifyClient({ apiKey: "offline", fetch: send, retryPolicy: false })
        .workspace(local.workspaceId).withContext({ userId: local.userId });
    return { local, sent, ws: workspace(fetch), other: workspace(local.fetch) };
}

const entry = (fields: { start: string; end: string; description?: string }) =>
    ({ key: "row-1", action: "timeEntries.create", body: { description: "import row 1", billable: false, ...fields } }) as WorkspaceChange;

describe("a create whose answer was lost, for values that Clockify stores in another form", () => {
    // live-time-forms.json rows 12 to 21, live-same-second.json rows 31 and 62: a new entry has both times in UTC and without the parts of a second.
    it.each([
        ["a start with a part of a second", { start: "2026-02-01T10:00:00.500Z", end: "2026-02-01T11:00:00Z" }],
        ["an end with a part of a second", { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00.999Z" }],
        ["both, with an offset", { start: "2026-02-01T11:00:00.900+01:00", end: "2026-02-01T12:00:00.100+01:00" }],
    ])("sends an entry once and offers it as the candidate: %s", async (_name, times) => {
        const { local, sent, ws } = lost("POST");
        const result = await ws.apply(await ws.plan([entry(times)]), { budget: 1, lag });
        const made = local.state.entries.filter((row) => row.description === "import row 1");
        expect(sent).toEqual([201]);
        expect(made).toHaveLength(1);
        expect(result.results).toMatchObject([{ status: "reconcile", candidate: made[0]!.id }]);
    });

    // input-limits.json rows 4, 19, 36 and 59: a name is trimmed. directory-clients.json row 43: a search with the space finds nothing.
    it.each(["tags", "clients", "projects", "tasks"] as const)("sends %s.create once when the name has space around it", async (resource) => {
        const { local, sent, ws } = lost("POST");
        const path = resource === "tasks" ? { path: { projectId: String(local.state.projects[2]!.id) } } : {};
        const plan = await ws.plan([{ key: "row-1", action: `${resource}.create`, ...path, body: { name: "  Field work " } } as WorkspaceChange]);
        const result = await ws.apply(plan, { budget: 1, lag });
        const made = local.state[resource].find((row: { name?: unknown }) => row.name === "Field work");
        expect(sent).toEqual([201]);
        expect(result.results).toMatchObject([{ status: "reconcile", candidate: made!.id }]);
    });

    // input-limits.json row 7 and live-tag-spaces.json rows 10 to 18: the stored name has a space there, and only a search with it finds the tag.
    // The last three are in no recording, so the tag must be found in both forms that are possible.
    it.each([
        ["a line break", "Field\nwork", "Field work"], ["a tab", "Field\twork", "Field work"], ["a no-break space", "Field\u00a0work", "Field work"],
        ["a tab at the edge", "\tField work", "Field work"], ["a tab at the edge", "\tField work", " Field work"],
        ["a no-break space at the edge", "Field work\u00a0", "Field work "],
    ])("finds a tag whose name has %s: %j stored as %j", async (_case, name, stored) => {
        const { local, sent, ws } = lost("POST", (twin) => { twin.state.tags.at(-1)!.name = stored; });
        const result = await ws.apply(await ws.plan([{ key: "row-1", action: "tags.create", body: { name } }]), { budget: 1, lag });
        expect(sent).toEqual([201]);
        expect(result.results).toMatchObject([{ status: "reconcile", candidate: local.state.tags.at(-1)!.id }]);
    });
});

describe("records that match a create before it is sent", () => {
    const times = { start: "2026-02-01T10:00:00.900Z", end: "2026-02-01T11:00:00.900Z" };
    const planned = async (body: { start: string; end: string; description: string }) => {
        const { ws, other } = lost("POST");
        const made = await other.timeEntries.create(body);
        const [item] = (await ws.plan([entry(times)])).items;
        return { made: made.id, existing: item!.existing };
    };

    it("counts an entry of the same second and not one of the next", async () => {
        const same = await planned({ start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z", description: "import row 1" });
        expect(same.existing).toEqual([same.made]);
        const next = await planned({ start: "2026-02-01T10:00:01Z", end: "2026-02-01T11:00:01Z", description: "import row 1" });
        expect(next.existing).toEqual([]);
    });

    it("does not count a project of the same name under another client", async () => {
        const { ws, other } = lost("POST");
        const [first, second] = [await other.clients.create({ name: "First" }), await other.clients.create({ name: "Second" })];
        const made = await other.projects.create({ name: "Website 2", clientId: first.id });
        const create = (key: string, clientId: string) => ({ key, action: "projects.create" as const, body: { name: " Website 2", clientId } });
        const { items } = await ws.plan([create("same", first.id), create("other", second.id)]);
        expect(items.map((item) => item.existing)).toEqual([[made.id], []]);
    });

    it("tells two descriptions apart that are instants of one second", async () => {
        const { ws, other } = lost("POST");
        await other.timeEntries.create({ ...times, description: "2026-02-01T10:00:00.100Z" });
        const [item] = (await ws.plan([entry({ ...times, description: "2026-02-01T10:00:00.900Z" })])).items;
        expect(item!.existing).toEqual([]);
    });

    it("stops as stale when another client makes the same entry after the review", async () => {
        const { sent, ws, other } = lost("POST");
        const plan = await ws.plan([entry(times)]);
        await other.timeEntries.create({ start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z", description: "import row 1" });
        await expect(ws.apply(plan, { budget: 1, lag })).rejects.toMatchObject({ code: "stale" });
        expect(sent).toEqual([]);
    });
});

it("reports a create as a match when Clockify holds the stored form of its values", async () => {
    const { other: ws } = lost("POST");
    const plan = await ws.plan([
        entry({ start: "2026-02-01T10:00:00.500Z", end: "2026-02-01T11:00:00.500Z" }),
        { key: "tag", action: "tags.create", body: { name: " Field work " } },
    ]);
    const { report } = await ws.apply(plan, { budget: 2, lag, journal: new MemoryPlanJournal(), report: true });
    expect(report!.items.map(({ key, verdict, differences }) => [key, verdict, differences])).toEqual([["row-1", "match", undefined], ["tag", "match", undefined]]);
});

describe("an update whose answer was lost, for values that Clockify stores in another form", () => {
    const update = (local: Twin, patch: object): WorkspaceChange =>
        ({ key: "fix", action: "timeEntries.update", path: { timeEntryId: local.fixtures.entries.own.id }, patch });
    const own = (local: Twin) => local.state.entries.find((row) => row.id === local.fixtures.entries.own.id)!;
    const settle = async (ws: ReturnType<typeof lost>["ws"], change: WorkspaceChange) => {
        const result = await ws.apply(await ws.plan([change]), { budget: 1, lag, report: true });
        return [result.results[0]!.status, result.report!.items[0]!.verdict];
    };

    // live-same-second.json rows 66 and 82: both parts of a second are cut when the end that was sent has one.
    it("reports it as applied when both times have a part of a second", async () => {
        const { local, sent, ws } = lost("PUT", (twin) => {
            Object.assign(own(twin).timeInterval, { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:01Z" });
        });
        expect(await settle(ws, update(local, { start: "2026-02-01T10:00:00.900Z", end: "2026-02-01T11:00:01.100Z" }))).toEqual(["applied", "match"]);
        expect(sent).toEqual([200]);
    });

    it("reports it as applied when a time has another offset (live-time-forms.json row 28)", async () => {
        const { local, sent, ws } = lost("PUT");
        expect(await settle(ws, update(local, { start: "2026-02-01T11:00:00+01:00", end: "2026-02-01T11:00:00Z" }))).toEqual(["applied", "match"]);
        expect(own(local).timeInterval).toMatchObject({ start: "2026-02-01T10:00:00Z" });
        expect(sent).toEqual([200]);
    });

    it("reports a trimmed name and tag IDs in another order as applied (input-limits-more.json row 4, developer-walk row 1389)", async () => {
        const tags = lost("PUT", (twin) => { twin.state.tags[0]!.name = "Renamed"; });
        const rename: WorkspaceChange = { key: "fix", action: "tags.update", path: { tagId: tags.local.state.tags[0]!.id }, patch: { name: " Renamed " } };
        expect(await settle(tags.ws, rename)).toEqual(["applied", "match"]);
        const { local, sent, ws, other } = lost("PUT", (twin) => { (own(twin).tagIds as string[]).sort(); });
        const ids = [(await other.tags.create({ name: "One" })).id, (await other.tags.create({ name: "Two" })).id];
        expect(await settle(ws, update(local, { tagIds: ids.sort().reverse() }))).toEqual(["applied", "match"]);
        expect([...tags.sent, ...sent]).toEqual([200, 200]);
    });

    // An old value that looks like the stored form proves nothing. In the last two forms Clockify keeps the part of `start`.
    it.each<[string, { start?: string; end?: string | null }, { start?: string; end?: string }]>([
        ["both times have a part", {}, { start: "2026-02-01T10:00:00.750Z", end: "2026-02-01T11:00:00.250Z" }],
        ["the end is written with .000", {}, { start: "2026-02-01T10:00:00.750Z", end: "2026-02-01T11:00:00.000Z" }],
        ["there is no end", { end: null }, { start: "2026-02-01T10:00:00.750Z" }],
    ])("sends an update again that never arrived, also when the old times look like the cut ones: %s", async (_name, before, patch) => {
        const { local, sent, ws } = lost("PUT", undefined, false);
        Object.assign(own(local).timeInterval, { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z", ...before });
        expect(await settle(ws, update(local, patch))).toEqual(["applied", "match"]);
        expect(sent).toEqual([0, 200]);
    });

    it.each<[string, { end?: string | null }, { end?: string }]>([
        ["the end is written with .000", {}, { end: "2026-02-01T11:00:00.000Z" }],
        ["there is no end", { end: null }, {}],
    ])("does not take a cut start for its own where Clockify keeps the part (live-update-part-of-a-second.json): %s", async (_name, before, end) => {
        const { local, sent, ws } = lost("PUT", (twin) => { Object.assign(own(twin).timeInterval, { start: "2026-02-01T10:00:00Z" }); });
        Object.assign(own(local).timeInterval, { start: "2026-02-01T09:00:00Z", end: "2026-02-01T11:00:00Z", ...before });
        expect(await settle(ws, update(local, { start: "2026-02-01T10:00:00.750Z", ...end }))).toEqual(["reconcile", "unknown"]);
        expect(sent).toEqual([200]);
    });

    it("counts a stored name as shown when Clockify answered the update, and not before it was sent", async () => {
        const { other: ws, local } = lost("PUT");
        const tag = local.state.tags[0]!;
        const plan = await ws.plan([{ key: "fix", action: "tags.update", path: { tagId: tag.id }, patch: { name: ` ${tag.name} ` } }]);
        const journal = new MemoryPlanJournal();
        expect((await ws.reconcile(plan, { journal })).items[0]!.verdict).toBe("not-applied");
        await ws.apply(plan, { budget: 1, lag, journal });
        expect((await ws.reconcile(plan, { journal })).items[0]!.verdict).toBe("match");
    });

    // live-same-second.json rows 90, 93 and 97: a start keeps its part of a second when the end has none, so a patch can take it out.
    it("sends a correction of less than a second, and again when the first one never arrived", async () => {
        const { local, sent, ws } = lost("PUT", undefined, false);
        Object.assign(own(local).timeInterval, { start: "2026-02-01T10:00:00.750Z", end: "2026-02-01T11:00:00Z" });
        expect(await settle(ws, update(local, { start: "2026-02-01T10:00:00Z" }))).toEqual(["applied", "match"]);
        expect(sent).toEqual([0, 200]);
        expect(own(local).timeInterval).toMatchObject({ start: "2026-02-01T10:00:00Z" });
    });
});
