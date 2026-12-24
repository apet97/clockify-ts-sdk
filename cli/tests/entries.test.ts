import { Command } from "commander";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerEntriesCommand } from "../src/commands/entries.js";

import { lastJson, makeProgram } from "./read-commands.helpers.js";
import { twinCli } from "./twin-cli.js";

function lastPayload(): Record<string, unknown> {
    return lastJson() as Record<string, unknown>;
}

function statusError(status: number, message: string): Error {
    const err = new Error(message) as Error & { statusCode: number };
    err.statusCode = status;
    return err;
}

interface ListClient {
    client: ClockifyClient;
    listCalls: Record<string, unknown>[];
}

function makeListClient(rows: unknown[], user: Record<string, unknown> = { id: "u-1" }): ListClient {
    const listCalls: Record<string, unknown>[] = [];
    const client = {
        users: {
            getCurrentUser: async () => user,
        },
        timeEntries: {
            listForUser: async (req: Record<string, unknown>) => {
                listCalls.push(req);
                return rows;
            },
        },
    };
    return { client: client as unknown as ClockifyClient, listCalls };
}

describe("entries list", () => {
    it("maps a fully populated entry and clamps --limit above 200", async () => {
        const { client, listCalls } = makeListClient([
            {
                id: "te-1",
                description: "Design review",
                projectId: "p-1",
                taskId: "tk-1",
                billable: true,
                timeInterval: { start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z", duration: "PT1H" },
            },
        ]);
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "list", "--limit", "999",
        ]);
        expect(listCalls[0]).toMatchObject({
            workspaceId: "ws-1",
            userId: "u-1",
            page: 1,
            "page-size": 200,
        });
        expect(listCalls[0]).not.toHaveProperty("start");
        expect(listCalls[0]).not.toHaveProperty("end");
        expect(listCalls[0]).not.toHaveProperty("description");
        const rows = lastJson() as Array<Record<string, unknown>>;
        expect(rows[0]).toMatchObject({
            id: "te-1",
            description: "Design review",
            project: "p-1",
            task: "tk-1",
            billable: true,
            start: "2026-06-01T09:00:00Z",
            end: "2026-06-01T10:00:00Z",
            duration: "PT1H",
        });
    });

    it("fills empty defaults for a bare entry and treats a missing billable as false", async () => {
        const { client } = makeListClient([{}]);
        await makeProgram(registerEntriesCommand, client).parseAsync(["node", "clk115", "--json", "entries", "list"]);
        const rows = lastJson() as Array<Record<string, unknown>>;
        expect(rows[0]).toEqual({
            id: "",
            description: "",
            project: "",
            task: "",
            billable: false,
            start: "",
            end: "",
            duration: "",
        });
    });

    it("treats a non-true billable value as false", async () => {
        const { client } = makeListClient([{ id: "te-2", billable: "yes" }]);
        await makeProgram(registerEntriesCommand, client).parseAsync(["node", "clk115", "--json", "entries", "list"]);
        const rows = lastJson() as Array<Record<string, unknown>>;
        expect(rows[0]).toMatchObject({ id: "te-2", billable: false });
    });

    it("forwards --from/--to/--description and --page to the request", async () => {
        const { client, listCalls } = makeListClient([]);
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "list", "--page", "3", "--from", "2026-06-01", "--to",
            "2026-06-30", "--description", "standup",
        ]);
        expect(listCalls[0]).toMatchObject({ page: 3, description: "standup" });
    });

    // Clockify reads the bounds as wall-clock time in the caller's time zone, so a bare date sent as midnight is the
    // caller's own calendar day.
    it("includes the final second of a bare --to date by sending exclusive next midnight", async () => {
        const { client, listCalls } = makeListClient([]);
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "list", "--from", "2026-06-01", "--to", "2026-06-30",
        ]);
        expect(listCalls[0]).toMatchObject({
            start: "2026-06-01T00:00:00Z",
            end: "2026-07-01T00:00:00Z",
        });
    });

    // An RFC3339 bound is an instant. Clockify would read its digits as wall-clock time in the caller's time zone, up to
    // 14 hours away, so the command asks for a wider window and keeps the entries that start in the one given. The
    // mock answers as Clockify does for a caller in America/Los_Angeles (UTC-7 in June).
    it("lists the entries that start between RFC3339 --from and --to, whatever the caller's time zone", async () => {
        const stored = ["2026-05-31T23:30:00Z", "2026-06-01T08:30:00Z", "2026-06-01T17:30:00Z", "2026-06-01T17:45:00Z"]
            .map((start) => ({ id: start, timeInterval: { start } }));
        const listCalls: Record<string, unknown>[] = [];
        const asLocal = (bound: unknown) => Date.parse(String(bound)) + 7 * 3_600_000;
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-1" }) },
            timeEntries: {
                listForUser: async (req: Record<string, unknown>) => {
                    listCalls.push(req);
                    return stored.filter(({ timeInterval }) => {
                        const at = Date.parse(timeInterval.start);
                        return at >= asLocal(req.start) && at < asLocal(req.end);
                    });
                },
            },
        } as unknown as ClockifyClient;
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "list", "--from", "2026-06-01T08:30:00Z", "--to",
            "2026-06-01T17:45:00Z",
        ]);
        expect((lastJson() as Array<{ id: string }>).map((row) => row.id)).toEqual(["2026-06-01T08:30:00Z", "2026-06-01T17:30:00Z"]);
        expect(listCalls).toHaveLength(1);
    });

    it("keeps a bare date as the caller's own day beside an RFC3339 bound", async () => {
        const { client, listCalls } = makeListClient([
            { id: "in", timeInterval: { start: "2026-06-01T02:00:00Z" } },
            { id: "late", timeInterval: { start: "2026-06-01T12:00:00Z" } },
        ]);
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "list", "--from", "2026-06-01", "--to", "2026-06-01T12:00:00Z",
        ]);
        expect(listCalls[0]).toMatchObject({ start: "2026-06-01T00:00:00Z", end: "2026-06-02T02:00:00.000Z" });
        expect((lastJson() as Array<{ id: string }>).map((row) => row.id)).toEqual(["in"]);
    });

    // Clockify answers a wider window than the instants ask for. A script reads pages until a short one, as with 0.2.0, so each
    // page holds --limit entries of the window that was asked for, except the last.
    it("fills each page with entries between RFC3339 bounds, so that only the last page is short", async () => {
        const stored = Array.from({ length: 9 }, (_, i) => `2026-06-0${9 - i}T10:00:00Z`).map((start) => ({ id: start, timeInterval: { start } }));
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-1" }) },
            timeEntries: {
                listForUser: async (req: Record<string, unknown>) => {
                    const size = Number(req["page-size"]);
                    const inside = stored.filter((row) => row.id >= String(req.start) && row.id < String(req.end));
                    return inside.slice((Number(req.page) - 1) * size, Number(req.page) * size);
                },
            },
        } as unknown as ClockifyClient;
        const pages: string[][] = [];
        do {
            await makeProgram(registerEntriesCommand, client).parseAsync([
                "node", "clk115", "--json", "entries", "list", "--limit", "2", "--page", String(pages.length + 1),
                "--from", "2026-06-03T11:00:00Z", "--to", "2026-06-08T09:00:00Z",
            ]);
            pages.push((lastJson() as Array<{ id: string }>).map((row) => row.id.slice(8, 10)));
        } while (pages.at(-1)!.length === 2);
        expect(pages).toEqual([["07", "06"], ["05", "04"], []]);
    });

    it.each([
        [["--limit", "2"], "Page 1 is full (2 entries). Read on with --page 2."],
        [["--limit", "2", "--page", "3"], "Page 3 is full (2 entries). Read on with --page 4."],
        [["--limit", "1", "--from", "2026-06-01T10:00:00Z"], "Page 1 is full (1 entries). Read on with --page 2."],
        [["--limit", "2", "--from", "2026-06-01T10:00:00Z"], undefined],
        [["--limit", "2", "--to", "2026-06-01T08:00:00Z"], undefined],
        [["--limit", "3"], undefined],
        [["--limit", "3", "--from", "2026-06-01T10:00:00Z"], undefined],
        [[], undefined],
    ])("says when the page was full, so that a later page may hold more: %j", async (options, warning) => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        onTestFinished(() => error.mockRestore());
        const { client } = makeListClient([
            { id: "early", timeInterval: { start: "2026-06-01T09:00:00Z" } },
            { id: "late", timeInterval: { start: "2026-06-01T11:00:00Z" } },
        ]);
        await makeProgram(registerEntriesCommand, client).parseAsync(["node", "clk115", "--json", "entries", "list", ...options]);
        expect(error.mock.calls.map(([line]) => String(line))).toEqual(warning === undefined ? [] : [`WARN ${warning}`]);
        const printed = (lastJson() as Array<{ id: string }>).map((row) => row.id);
        expect(printed).toEqual(options.includes("--from") ? ["late"] : options.includes("--to") ? [] : ["early", "late"]);
    });

    it("rejects an unparseable --from before listing", async () => {
        const { client, listCalls } = makeListClient([]);
        await expect(
            makeProgram(registerEntriesCommand, client).parseAsync([
                "node", "clk115", "--json", "entries", "list", "--from", "not-a-date",
            ]),
        ).rejects.toThrow(/--from .* is not a valid date/);
        expect(listCalls).toHaveLength(0);
    });

    it("rejects a non-positive or non-numeric --limit before listing", async () => {
        const { client, listCalls } = makeListClient([]);
        for (const bad of ["0", "abc", "-5"]) {
            await expect(
                makeProgram(registerEntriesCommand, client).parseAsync([
                    "node", "clk115", "--json", "entries", "list", "--limit", bad,
                ]),
            ).rejects.toMatchObject({ code: "commander.invalidArgument" });
        }
        expect(listCalls).toHaveLength(0);
    });

    it("throws when the current user has no usable id", async () => {
        const { client, listCalls } = makeListClient([], { id: 12345 });
        await expect(
            makeProgram(registerEntriesCommand, client).parseAsync(["node", "clk115", "--json", "entries", "list"]),
        ).rejects.toThrow(/could not determine user ID/);
        expect(listCalls).toHaveLength(0);
    });

    it("propagates a 404 from listForUser with its status code attached", async () => {
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-1" }) },
            timeEntries: {
                listForUser: async () => {
                    throw statusError(404, "HTTP 404: workspace not accessible");
                },
            },
        };
        await expect(
            makeProgram(registerEntriesCommand, client as unknown as ClockifyClient).parseAsync([
                "node", "clk115", "--json", "entries", "list",
            ]),
        ).rejects.toMatchObject({ statusCode: 404 });
    });
});

describe("entries delete", () => {
    interface DeleteClient {
        client: ClockifyClient;
        deleteCalls: Record<string, unknown>[];
    }

    function makeDeleteClient(): DeleteClient {
        const deleteCalls: Record<string, unknown>[] = [];
        const client = {
            timeEntries: {
                delete: async (req: Record<string, unknown>) => {
                    deleteCalls.push(req);
                    return undefined;
                },
            },
        };
        return { client: client as unknown as ClockifyClient, deleteCalls };
    }

    it("deletes by id and emits a deleted receipt with recovery next-step", async () => {
        const { client, deleteCalls } = makeDeleteClient();
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "delete", "te-9",
        ]);
        expect(deleteCalls[0]).toMatchObject({ workspaceId: "ws-1", timeEntryId: "te-9" });
        const payload = lastPayload();
        expect(payload).toMatchObject({
            ok: true,
            action: "entries.delete",
            entity: "time_entry",
            deleted: true,
            id: "te-9",
            message: "deleted time entry te-9",
        });
        expect(payload.ids).toMatchObject({ entryId: "te-9" });
        expect((payload.changed as { deleted: Array<Record<string, unknown>> }).deleted).toEqual([
            { type: "time_entry", id: "te-9" },
        ]);
        const next = payload.next as Array<Record<string, unknown>>;
        expect(next[0]?.command).toContain("entries list");
    });

    it("rejects when no id argument is supplied", async () => {
        const { client, deleteCalls } = makeDeleteClient();
        await expect(
            makeProgram(registerEntriesCommand, client).parseAsync(["node", "clk115", "--json", "entries", "delete"]),
        ).rejects.toMatchObject({ code: "commander.missingArgument" });
        expect(deleteCalls).toHaveLength(0);
    });

    it("propagates a 403 from the delete call so the process can exit non-zero", async () => {
        const client = {
            timeEntries: {
                delete: async () => {
                    throw statusError(403, "HTTP 403: forbidden");
                },
            },
        };
        await expect(
            makeProgram(registerEntriesCommand, client as unknown as ClockifyClient).parseAsync([
                "node", "clk115", "--json", "entries", "delete", "te-locked",
            ]),
        ).rejects.toMatchObject({ statusCode: 403 });
    });

    it("requires a configured workspace before deleting", async () => {
        const { client } = makeDeleteClient();
        const program = new Command();
        program.exitOverride();
        program.option("--json", "Emit JSON.", false);
        registerEntriesCommand(program, {
            loadConfig: () => ({ apiKey: "k" }),
            buildClient: () => client,
        });
        await expect(
            program.parseAsync(["node", "clk115", "--json", "entries", "delete", "te-1"]),
        ).rejects.toThrow(/workspace ID not set/);
    });
});

describe("entries get-many", () => {
    function makeBatchClient(rows: unknown[]): {
        client: ClockifyClient;
        calls: Record<string, unknown>[];
    } {
        const calls: Record<string, unknown>[] = [];
        const client = {
            timeEntries: {
                getMultipleTimeEntries: async (req: Record<string, unknown>) => {
                    calls.push(req);
                    return rows;
                },
            },
        };
        return { client: client as unknown as ClockifyClient, calls };
    }

    it("splits --ids and defaults --hydrated to false", async () => {
        const { client, calls } = makeBatchClient([
            {
                id: "e-1",
                description: "work",
                projectId: "p-1",
                billable: true,
                timeInterval: { start: "2026-08-01T09:00:00Z", end: "2026-08-01T10:00:00Z", duration: "PT1H" },
            },
        ]);
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "get-many", "--ids", "e-1, e-2",
        ]);
        expect(calls[0]).toEqual({
            workspaceId: "ws-1",
            body: { timeEntryIds: ["e-1", "e-2"], hydrated: false },
        });
        expect(lastJson()).toEqual([
            {
                id: "e-1",
                description: "work",
                project: "p-1",
                task: "",
                billable: true,
                start: "2026-08-01T09:00:00Z",
                end: "2026-08-01T10:00:00Z",
                duration: "PT1H",
            },
        ]);
    });

    it("preserves hydrated project, task and tag detail", async () => {
        const detail = { project: { name: "Alpha" }, task: { name: "Build" }, tags: [{ name: "Paid" }] };
        const { client, calls } = makeBatchClient([detail]);
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "get-many", "--ids", "e-1", "--hydrated",
        ]);
        expect(calls[0]?.body).toEqual({ timeEntryIds: ["e-1"], hydrated: true });
        expect(lastJson()).toMatchObject([detail]);
    });

    it("rejects an --ids value with no usable ID", async () => {
        const { client } = makeBatchClient([]);
        await expect(
            makeProgram(registerEntriesCommand, client).parseAsync([
                "node", "clk115", "--json", "entries", "get-many", "--ids", " , ",
            ]),
        ).rejects.toThrow(/--ids needs at least one time-entry ID/u);
    });
});

describe("entries list --time-view-mode", () => {
    it("forwards the validated mode as the timeViewMode query value", async () => {
        const { client, listCalls } = makeListClient([]);
        await makeProgram(registerEntriesCommand, client).parseAsync([
            "node", "clk115", "--json", "entries", "list", "--time-view-mode", "time_sensitive_view",
        ]);
        expect(listCalls[0]).toMatchObject({ timeViewMode: "TIME_SENSITIVE_VIEW" });
    });

    it("rejects an unknown mode before the current-user lookup or list call", async () => {
        let userLookups = 0;
        const listCalls: unknown[] = [];
        const client = {
            users: { getCurrentUser: async () => (userLookups++, { id: "u-1" }) },
            timeEntries: { listForUser: async (req: unknown) => (listCalls.push(req), []) },
        } as unknown as ClockifyClient;
        await expect(
            makeProgram(registerEntriesCommand, client).parseAsync([
                "node", "clk115", "--json", "entries", "list", "--time-view-mode", "BOGUS",
            ]),
        ).rejects.toThrow(/Unknown --time-view-mode "BOGUS"/);
        expect(userLookups).toBe(0);
        expect(listCalls).toHaveLength(0);
    });
});

describe("entries list for a person and for a script", () => {
    /** An entry at 00:30 on 2 December in Belgrade, on a project with a task. */
    async function lateEntry() {
        const { twin, client, cli } = twinCli({ timeZone: "Europe/Belgrade" });
        const { workspaceId } = twin;
        const project = await client.projects.create({ workspaceId, body: { name: "Website" } });
        const task = await client.tasks.create({ workspaceId, projectId: project.id, body: { name: "Checkout" } });
        const entry = await client.timeEntries.create({ workspaceId, body: {
            start: "2026-12-01T23:30:00Z", end: "2026-12-02T01:00:00Z", description: "Late", projectId: project.id, taskId: task.id!,
        } });
        const asked = vi.spyOn(client.timeEntries, "listForUser"), readUser = vi.spyOn(client.users, "getCurrentUser");
        const list = (...args: string[]) => cli("entries", "list", "--from", "2026-12-02", "--to", "2026-12-02", ...args);
        return { client, list, asked, readUser, ids: [entry.id, project.id, task.id!] };
    }

    it("shows names, the local day and a short duration in the table, in the columns that --fields knows", async () => {
        const { list, asked } = await lateEntry();
        const { out } = await list("--fields", "project,task,start,end,duration");
        expect(out.split("\n").find((line) => line.includes("Website"))?.split("│").map((cell) => cell.trim()).filter(Boolean))
            .toEqual(["Website", "Checkout", "2026-12-02 00:30", "2026-12-02 02:00", "1h30m"]);
        expect(asked.mock.calls[0]?.[0]).toMatchObject({ hydrated: true });
    });

    it("keeps UTC with its Z in the table when the time zone cannot be read", async () => {
        const { list, readUser, client } = await lateEntry();
        const user = await client.users.getCurrentUser();
        readUser.mockResolvedValue({ ...user, settings: { ...user.settings, timeZone: "" } } as never);
        expect((await list("--fields", "start")).out).toContain("2026-12-01T23:30:00Z");
    });

    it("keeps the request and the output of JSON, NDJSON and CSV", async () => {
        const { list, asked, ids: [id, project, task] } = await lateEntry();
        const row = { id, description: "Late", project, task, billable: false, start: "2026-12-01T23:30:00Z", end: "2026-12-02T01:00:00Z", duration: "PT1H30M" };
        expect(JSON.parse((await list("--json")).out)).toEqual([row]);
        expect(JSON.parse((await list("--output", "ndjson")).out)).toEqual(row);
        expect((await list("--output", "csv")).out).toBe(`${Object.keys(row).join(",")}\n${Object.values(row).join(",")}`);
        for (const [request] of asked.mock.calls) expect(request).not.toHaveProperty("hydrated");
    });

    it("says in the help how to get the entries of other people", async () => {
        const { buildProgram } = await import("../src/index.js");
        const list = buildProgram().commands.find((command) => command.name() === "entries")?.commands.find((command) => command.name() === "list");
        expect(list?.helpInformation().replace(/\s+/g, " ")).toContain("reports detailed");
    });
});

describe("entries update", () => {
    async function loggedEntry(fields: object = {}) {
        const { twin, client, cli } = twinCli({ timeZone: "Europe/Belgrade" });
        const { workspaceId } = twin;
        const named = async (name: string, billable: boolean) => client.projects.create({ workspaceId, body: { name, billable } });
        const website = await named("Website", true), shop = await named("Shop", true), internal = await named("Internal", false);
        const task = await client.tasks.create({ workspaceId, projectId: website.id, body: { name: "Checkout" } });
        const tag = await client.tags.create({ workspaceId, body: { name: "focus" } }), urgent = await client.tags.create({ workspaceId, body: { name: "urgent" } });
        const { id = "" } = await client.timeEntries.create({ workspaceId, body: {
            start: "2026-12-01T08:00:00Z", end: "2026-12-01T09:00:00Z", description: "Before",
            projectId: website.id, taskId: task.id!, tagIds: [tag.id!], billable: true, ...fields,
        } });
        const read = async () => {
            const { description, projectId, taskId, tagIds, billable, timeInterval } = await client.timeEntries.get({ workspaceId, timeEntryId: id });
            return { description, projectId, taskId, tagIds, billable, start: timeInterval.start, end: timeInterval.end };
        };
        const before = await read();
        const send = vi.spyOn(client.timeEntries, "update"), get = vi.spyOn(client.timeEntries, "get");
        const update = (...args: string[]) => cli("entries", "update", id, ...args, "--json");
        const warnings = ({ out }: { out: string }) => (JSON.parse(out) as { warnings: string[] }).warnings;
        return { id, read, before, send, get, update, warnings, website, shop, internal, urgent };
    }

    it("changes only the description and keeps every other field", async () => {
        const { id, read, before, update } = await loggedEntry();
        const { code, out } = await update("-d", "After");
        expect(code).toBe(0);
        expect(JSON.parse(out)).toMatchObject({ ok: true, action: "entries.update", ids: { entryId: id }, description: "After", warnings: [] });
        expect(await read()).toEqual({ ...before, description: "After" });
    });

    it("takes names, replaces the tags and reads a time on the clock of the profile", async () => {
        const { read, before, update, urgent } = await loggedEntry();
        expect((await update("--tag", "urgent", "--start", "2026-12-01T09:30", "--end", "2026-12-01T17:00", "--no-billable")).code).toBe(0);
        expect(await read()).toEqual({ ...before, tagIds: [urgent.id], start: "2026-12-01T08:30:00Z", end: "2026-12-01T16:00:00Z", billable: false });
    });

    it("says that the task of the old project was removed", async () => {
        const { read, before, update, warnings, shop } = await loggedEntry();
        expect(warnings(await update("--project", "Shop"))).toEqual([expect.stringContaining("task of the entry belonged to its old project")]);
        expect(await read()).toEqual({ ...before, projectId: shop.id, taskId: null });
    });

    it("says when the billable flag no longer fits the new project", async () => {
        const moved = await loggedEntry();
        expect(moved.warnings(await moved.update("--project", "Internal"))).toContainEqual(expect.stringMatching(/stays billable.*--no-billable/));
        const unassigned = await loggedEntry({ projectId: undefined, taskId: undefined, billable: false });
        expect(unassigned.warnings(await unassigned.update("--project", "Website"))).toEqual([expect.stringMatching(/stays not billable.*Pass --billable/)]);
        expect((await unassigned.read()).billable).toBe(false);
    });

    // live-open-entries-and-projects.json row 29: the update of a member answers 200 without the archived tag that the entry had.
    it("says that Clockify took an archived tag off the entry", async () => {
        const { update, warnings, send, before } = await loggedEntry();
        send.mockResolvedValueOnce({ ...before, tagIds: [] } as never);
        expect(warnings(await update("-d", "After"))).toEqual([expect.stringContaining(`Clockify removed tags that the update sent: ${before.tagIds?.[0]}.`)]);
    });

    it.each([
        ["no option", []],
        ["a time without a day", ["--end", "17:00"]],
        ["a time that the clock skips", ["--end", "2026-03-29T02:30"]],
    ])("refuses %s with exit 2, before it reads the entry", async (_, args) => {
        const { update, send, get } = await loggedEntry();
        expect((await update(...args)).code).toBe(2);
        expect(get).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });

    it("needs a project for a task", async () => {
        const { update, send } = await loggedEntry({ projectId: undefined, taskId: undefined });
        const { code, err } = await update("--task", "Checkout");
        expect(code).toBe(2);
        expect(err).toContain("--task needs --project");
        expect(send).not.toHaveBeenCalled();
    });
});
