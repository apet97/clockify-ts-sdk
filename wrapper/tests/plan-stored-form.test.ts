import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { differences, unshown } from "../internal/plan-readback.js";
import { createClockifyLag } from "../lag.js";
import { describePlan, MemoryPlanJournal, previousPlanValues, resolveMutation, type WorkspaceChange } from "../plan.js";

const lag = createClockifyLag({ scale: 0 });

type Twin = ReturnType<typeof createClockifyEmulator>;

/** The first writes of this method lose their answer, or never arrive. `stores` then writes what a recording shows that Clockify keeps. */
function lost(method: "POST" | "PUT", stores?: (local: Twin) => void, arrives = true, losses = 1) {
    const local = createClockifyEmulator({ rateLimit: false });
    const sent: number[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.method !== method || sent.length >= losses) {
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

    // Each form of a name in the recordings input-limits (rows 4 to 62), live-tag-spaces (10 and 15) and live-tag-spaces-at-the-end
    // (10 to 37). Their other names have no white space and are stored as sent. A strict search finds the name only in its stored form.
    it.each([
        ["tags", "  tagpad  ", "tagpad"], ["clients", "  clpad  ", "clpad"], ["projects", "  ppad  ", "ppad"], ["tasks", "  tpad  ", "tpad"],
        ["tags", "tag&\"'\u00e9\u6f22\ud83d\ude42", "tag&\"'\u00e9\u6f22\ud83d\ude42"], ["tags", "tag\nline", "tag line"],
        ["tags", "a\tb", "a b"], ["tags", "c\u00a0d", "c d"], ["tags", "aa\t", "aa"], ["tags", "bb\u00a0", "bb"], ["tags", "c  d", "c d"],
        ["tags", "e\t\u00a0f", "e  f"], ["tags", "g\th", "g h"], ["tags", "i\t\tj", "i j"], ["tags", "k\t l", "k l"],
        ["tags", "m \u00a0n", "m  n"], ["tags", "o\u00a0\u00a0p", "o  p"], ["tags", "q\r\nr", "q r"],
        ["tags", "s\u202ft\u2003u\u3000v", "s\u202ft u v"], ["clients", "client\tb\u00a0c  d\t", "client b c d"],
        ["projects", "project\tb\u00a0c  d\t", "project b c d"], ["tasks", "task\tb\u00a0c  d\t", "task b c d"],
        // Not recorded: a tab at the start. The search finds both forms that are possible.
        ["tags", "\tField work", "Field work"], ["tags", "\tField work", " Field work"],
    ] as const)("finds the record of %s.create for the name %j, stored as %j", async (resource, name, stored) => {
        const { local, sent, ws } = lost("POST", (twin) => { twin.state[resource].at(-1)!.name = stored; });
        const path = resource === "tasks" ? { path: { projectId: String(local.state.projects[2]!.id) } } : {};
        const plan = await ws.plan([{ key: "row-1", action: `${resource}.create`, ...path, body: { name } } as WorkspaceChange]);
        const result = await ws.apply(plan, { budget: 1, lag });
        expect(sent).toEqual([201]);
        expect(result.results).toMatchObject([{ status: "reconcile", candidate: local.state[resource].at(-1)!.id }]);
    });

    it.each([["a figure space", "\u2007"], ["a byte order mark", "\ufeff"], ["a control character", "\u0007"], ["half an emoji", "\ud83d"]])(
        "sends no second create when the search misses a text with %s, which no recording has", async (_case, character) => {
            for (const change of [
                // A plan refuses half a character in a name, because a search with it is not possible.
                ...(character === "\ud83d" ? [] : [{ key: "row-1", action: "tags.create", body: { name: `Field${character}work` } }]),
                entry({ start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z", description: `import${character}row` }),
            ] as WorkspaceChange[]) {
                const { sent, ws } = lost("POST", ({ state }) => {
                    if (change.action === "tags.create") state.tags.at(-1)!.name = "Fieldwork";
                    else state.entries.find((row) => row.description === `import${character}row`)!.description = "import?row";
                });
                const [plan, journal] = [await ws.plan([change]), new MemoryPlanJournal()];
                for (let run = 0; run < 2; run++) {
                    expect((await ws.apply(plan, { budget: 1, lag, journal })).results).toMatchObject([{ status: "reconcile" }]);
                }
                expect(sent).toEqual([201]);
            }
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
    const setTimes = (local: Twin, times: object) => Object.assign(own(local).timeInterval as object, times);
    const settle = async (ws: ReturnType<typeof lost>["ws"], change: WorkspaceChange) => {
        const result = await ws.apply(await ws.plan([change]), { budget: 1, lag, report: true });
        return [result.results[0]!.status, result.report!.items[0]!.verdict];
    };

    // live-same-second.json rows 66 and 82: both parts of a second are cut when the end that was sent has one.
    it("reports it as applied when both times have a part of a second", async () => {
        const { local, sent, ws } = lost("PUT", (twin) => {
            setTimes(twin, { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:01Z" });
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
        const rename: WorkspaceChange = { key: "fix", action: "tags.update", path: { tagId: String(tags.local.state.tags[0]!.id) }, patch: { name: " Renamed " } };
        expect(await settle(tags.ws, rename)).toEqual(["applied", "match"]);
        const { local, sent, ws, other } = lost("PUT", (twin) => { (own(twin).tagIds as string[]).sort(); });
        const ids = [(await other.tags.create({ name: "One" })).id, (await other.tags.create({ name: "Two" })).id];
        expect(await settle(ws, update(local, { tagIds: ids.sort().reverse() }))).toEqual(["applied", "match"]);
        expect([...tags.sent, ...sent]).toEqual([200, 200]);
    });

    // Clockify cuts both parts (live-same-second.json rows 66 to 110) and trims a name, so the record is the same with and without the update.
    it.each([true, false])("sends an update once whose stored form is the old value, and leaves it to a person (arrives: %s)", async (arrives) => {
        const whole = (twin: Twin) => { setTimes(twin, { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z" }); };
        const cut = lost("PUT", whole, arrives, 2);
        whole(cut.local);
        const parts = update(cut.local, { start: "2026-02-01T10:00:00.750Z", end: "2026-02-01T11:00:00.250Z" });
        expect(await settle(cut.ws, parts)).toEqual(["reconcile", "unknown"]);
        const tags = lost("PUT", undefined, arrives, 2);
        const { id, name } = tags.local.state.tags[0]!;
        const rename: WorkspaceChange = { key: "fix", action: "tags.update", path: { tagId: String(id) }, patch: { name: ` ${name} ` } };
        expect(await settle(tags.ws, rename)).toEqual(["reconcile", "unknown"]);
        const once = arrives ? [200] : [0];
        expect([cut.sent, tags.sent]).toEqual([once, once]);
    });

    // An old value that looks like the cut form proves nothing. In these forms Clockify keeps the part of `start`.
    it.each<[string, { start?: string; end?: string | null }, { start?: string; end?: string }]>([
        ["the end is written with .000", {}, { start: "2026-02-01T10:00:00.750Z", end: "2026-02-01T11:00:00.000Z" }],
        ["there is no end", { end: null }, { start: "2026-02-01T10:00:00.750Z" }],
    ])("sends an update again that never arrived, also when the old times look like the cut ones: %s", async (_name, before, patch) => {
        const { local, sent, ws } = lost("PUT", undefined, false);
        setTimes(local, { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z", ...before });
        expect(await settle(ws, update(local, patch))).toEqual(["applied", "match"]);
        expect(sent).toEqual([0, 200]);
    });

    it.each<[string, { end?: string | null }, { end?: string }]>([
        ["the end is written with .000", {}, { end: "2026-02-01T11:00:00.000Z" }],
        ["there is no end", { end: null }, {}],
    ])("does not take a cut start for its own where Clockify keeps the part (live-update-part-of-a-second.json): %s", async (_name, before, end) => {
        const { local, sent, ws } = lost("PUT", (twin) => { setTimes(twin, { start: "2026-02-01T10:00:00Z" }); });
        setTimes(local, { start: "2026-02-01T09:00:00Z", end: "2026-02-01T11:00:00Z", ...before });
        expect(await settle(ws, update(local, { start: "2026-02-01T10:00:00.750Z", ...end }))).toEqual(["reconcile", "unknown"]);
        expect(sent).toEqual([200]);
    });

    it("counts a stored name as shown when Clockify answered the update, and not before it was sent", async () => {
        const { other: ws, local } = lost("PUT");
        const tag = local.state.tags[0]!;
        const plan = await ws.plan([{ key: "fix", action: "tags.update", path: { tagId: String(tag.id) }, patch: { name: ` ${tag.name} ` } }]);
        const journal = new MemoryPlanJournal();
        expect((await ws.reconcile(plan, { journal })).items[0]!.verdict).toBe("not-applied");
        await ws.apply(plan, { budget: 1, lag, journal });
        expect((await ws.reconcile(plan, { journal })).items[0]!.verdict).toBe("match");
    });

    // live-same-second.json rows 90, 93 and 97: a start keeps its part of a second when the end has none, so a patch can take it out.
    it("sends a correction of less than a second, and again when the first one never arrived", async () => {
        const { local, sent, ws } = lost("PUT", undefined, false);
        setTimes(local, { start: "2026-02-01T10:00:00.750Z", end: "2026-02-01T11:00:00Z" });
        expect(await settle(ws, update(local, { start: "2026-02-01T10:00:00Z" }))).toEqual(["applied", "match"]);
        expect(sent).toEqual([0, 200]);
        expect(own(local).timeInterval).toMatchObject({ start: "2026-02-01T10:00:00Z" });
    });
});

describe("an update of a field that Clockify shows in another form than it takes", () => {
    type World = ReturnType<typeof lost>;
    const fresh = async ({ local, other }: World) => other.projects.create({ name: `Stored form ${local.state.projects.length}` });
    const task = async (world: World) => {
        const { id: projectId } = await fresh(world);
        return { projectId, taskId: (await world.other.tasks.create({ projectId, name: "Paint" })).id };
    };
    const field = async ({ other }: World, value: object) => {
        const made = [];
        for (const name of ["Site", "Shift"]) {
            made.push(await other.customFields.createForWorkspace({ name, type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", workspaceDefaultValue: "old" }));
        }
        const entry = await other.timeEntries.create({ start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z", billable: false });
        return { action: "timeEntries.update", path: { timeEntryId: entry.id }, patch: { customFields: [{ customFieldId: made[0]!.id, ...value }] } };
    };
    const setRate = async (world: World, rate: object) =>
        ({ action: "projects.update", path: { projectId: (await fresh(world)).id }, patch: { hourlyRate: rate } });
    const forms: [string, (world: World) => Promise<object>, string[]?][] = [
        // entry-rules-2026-12-22.json rows 362 and 363: the request names one field and the reply lists all of them, without sourceType.
        ["one custom field of two", (world) => field(world, { value: "new" })],
        ["a custom field with its source", (world) => field(world, { value: "new", sourceType: "WORKSPACE" })],
        // live-rates-on-entries.json row 58: the reply to a rate with a start date holds the amount and the currency.
        ["a rate with a start date", (world) => setRate(world, { amount: 2000, since: "2026-01-01T00:00:00Z" }), ["hourlyRate.since"]],
        // probe-project-writes.json rows 7 and 17.
        ["an estimate in minutes", async (world) => ({ action: "tasks.update", path: await task(world), patch: { estimate: "PT90M" } })],
        ["an assignee", async (world) => ({ action: "tasks.update", path: await task(world), patch: { assigneeId: world.local.userId } })],
    ];

    it.each(forms)("is done once Clockify has it, also when the answer was lost: %s", async (_name, make, unverified) => {
        for (const arrives of [true, false]) {
            const world = lost("PUT", undefined, arrives);
            const change = { key: "fix", ...await make(world) } as WorkspaceChange;
            const plan = await world.ws.plan([change, { key: "next", action: "tags.create", body: { name: "after" } }]);
            const { complete, results, report } = await world.ws.apply(plan, { budget: 2, lag, report: true });
            expect([complete, results.map(({ status }) => status)]).toEqual([true, ["applied", "applied"]]);
            expect(world.sent).toEqual(arrives ? [200] : [0, 200]);
            expect(report!.items[0]).toMatchObject({ verdict: "match", ...(unverified && { unverified }) });
            expect(report!.converged).toBe(true);
            // A date alone can be a real change, so a rate with one is sent again.
            expect((await world.ws.plan([change])).items[0]!.kind).toBe(unverified ? "update" : "unchanged");
        }
    });

    // live-rates-on-entries.json row 58: a read shows a rate without its since, so the project looks the same with and without this update.
    it.each<[string, boolean, number]>([
        ["one answer was lost", true, 1], ["each answer is lost", true, 2], ["the request never arrived", false, 1],
    ])("sends a new start date of the same rate once and leaves it to a person: %s", async (_name, arrives, losses) => {
        const world = lost("PUT", undefined, arrives, losses);
        const { id: projectId } = await world.other.projects.create({ name: "Dated rate", hourlyRate: { amount: 5000 } });
        const plan = await world.ws.plan([
            { key: "fix", action: "projects.update", path: { projectId }, patch: { hourlyRate: { amount: 5000, since: "2026-01-01T00:00:00Z" } } },
        ]);
        const journal = new MemoryPlanJournal();
        const once = arrives ? [200] : [0];
        for (let run = 0; run < 2; run++) {
            const { complete, results, report } = await world.ws.apply(plan, { budget: 1, lag, journal, report: true });
            expect(complete).toBe(false);
            expect(results).toMatchObject([{ status: "reconcile", record: { state: "reconcile" } }]);
            expect(results[0]!.reason).toMatch(/cannot show .*\(hourlyRate\.since\).*resolveMutation/u);
            expect(report!.items[0]).toMatchObject({ verdict: "unknown", unverified: ["hourlyRate.since"] });
            expect(world.sent).toEqual(once);
        }
        const [item] = plan.items;
        await resolveMutation(journal, item!.journalKey, (await journal.read(item!.journalKey))!, { outcome: "not-applied" });
        await world.other.apply(plan, { budget: 1, lag, journal });
        expect((await journal.read(item!.journalKey))!.state).toBe("committed");
    });

    it("decides by another change of the same patch that a read shows", async () => {
        for (const arrives of [true, false]) {
            for (const shown of [{ name: "Renamed" }, { hourlyRate: { amount: 6000, since: "2026-01-01T00:00:00Z" } }]) {
                const world = lost("PUT", undefined, arrives);
                const { id: projectId } = await world.other.projects.create({ name: "Dated rate", hourlyRate: { amount: 5000 } });
                const patch = { hourlyRate: { amount: 5000, since: "2026-01-01T00:00:00Z" }, ...shown };
                const plan = await world.ws.plan([{ key: "fix", action: "projects.update", path: { projectId }, patch }]);
                expect((await world.ws.apply(plan, { budget: 1, lag })).results).toMatchObject([{ status: "applied" }]);
                expect(world.sent).toEqual(arrives ? [200] : [0, 200]);
            }
        }
    });

    // The twin has no recording of includeApproved on a project, so this compares the values themselves.
    it("does not take the reach of a rate for a difference, and reports it as not confirmed", () => {
        const desired = { hourlyRate: { amount: 2000, since: "2026-01-01T00:00:00Z", includeApproved: true } };
        expect(differences(desired, { hourlyRate: { amount: 2000, currency: "USD" } })).toEqual([]);
        expect(differences(desired, { hourlyRate: { amount: 1000, currency: "USD" } })).toEqual(["hourlyRate.amount"]);
        expect(unshown(desired, false)).toEqual(["hourlyRate.since", "hourlyRate.includeApproved"]);
    });

    it("still sees another value as a difference", async () => {
        const world = lost("PUT");
        const spoil = async (make: (world: World) => Promise<object>, undo: (change: WorkspaceChange) => Promise<unknown>) => {
            const change = { key: "fix", ...await make(world) } as WorkspaceChange;
            const plan = await world.other.plan([change]);
            const journal = new MemoryPlanJournal();
            await world.other.apply(plan, { budget: 1, lag, journal });
            await undo(change);
            return (await world.other.reconcile(plan, { journal })).items[0]!;
        };
        const update = (change: WorkspaceChange, body: object) => (change.action.startsWith("projects")
            ? world.other.projects.update({ ...change.path, name: "Renamed", billable: true, isPublic: true, ...body } as never)
            : world.other.tasks.update({ ...change.path, name: "Paint", ...body } as never));
        expect(await spoil(forms[2]![1], (change) => update(change, { hourlyRate: { amount: 1 } }))).toMatchObject({ verdict: "drift", differences: ["hourlyRate"] });
        expect(await spoil(forms[3]![1], (change) => update(change, { estimate: "PT2H" }))).toMatchObject({ verdict: "drift", differences: ["estimate"] });
        expect(await spoil(forms[4]![1], (change) => update(change, {}))).toMatchObject({ verdict: "drift", differences: ["assigneeId"] });
    });

    it("shows a person the old value of the fields that the patch names, and no other", async () => {
        const world = lost("PUT");
        const change = { key: "fix", ...await field(world, { value: "new" }) } as WorkspaceChange;
        const { customFields: [named] } = change.patch as { customFields: [{ customFieldId: string }] };
        const plan = await world.other.plan([change]);
        const old = { customFields: [{ customFieldId: named.customFieldId, value: "old" }] };
        expect(previousPlanValues(plan.items[0]!)).toEqual(old);
        expect(describePlan(plan).lines[0]).toContain(`customFields ${JSON.stringify(old.customFields)} → ${JSON.stringify([named])}`);
    });
});

// live-approval-details.json row 8: isPublic is shown as public, and a rate without its start date. probe-project-writes.json row 18: the assignee.
it("reports created projects and tasks as a match when Clockify shows their fields in another form", async () => {
    const { other: ws, local } = lost("POST");
    const { id: projectId } = await ws.projects.create({ name: "Parent" });
    const plan = await ws.plan([
        { key: "shared", action: "projects.create", body: { name: "Shared", isPublic: true, hourlyRate: { amount: 2000, since: "2026-01-01T00:00:00Z" } } },
        { key: "secret", action: "projects.create", body: { name: "Secret", isPublic: false } },
        { key: "task", action: "tasks.create", path: { projectId }, body: { name: "Paint", assigneeId: local.userId } },
    ]);
    const { report } = await ws.apply(plan, { budget: 3, lag, report: true });
    expect(report!.items.map(({ key, verdict, differences, unverified }) => [key, verdict, differences, unverified])).toEqual([
        ["shared", "match", undefined, ["hourlyRate.since"]], ["secret", "match", undefined, undefined], ["task", "match", undefined, undefined],
    ]);
});
