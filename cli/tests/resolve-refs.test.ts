import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { describe, expect, it } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import {
    resolveClientId,
    resolveProjectId,
    resolveTagIds,
    resolveTaskId,
} from "../src/commands/resolve-refs.js";
import type { LookupError } from "../src/failure.js";

const ID = "b".repeat(24);

type ListCall = Record<string, unknown>;

function clientWith(lists: {
    projects?: unknown[] | ((req: ListCall) => Promise<unknown[]>);
    clients?: unknown[] | ((req: ListCall) => Promise<unknown[]>);
    tasks?: unknown[] | ((req: ListCall) => Promise<unknown[]>);
    tags?: unknown[] | ((req: ListCall) => Promise<unknown[]>);
}): ClockifyClient {
    const list = (rows?: unknown[] | ((req: ListCall) => Promise<unknown[]>)) =>
        async (req: ListCall): Promise<unknown[]> =>
            typeof rows === "function" ? rows(req) : (rows ?? []);
    return {
        projects: { list: list(lists.projects) },
        clients: { list: list(lists.clients) },
        tasks: { list: list(lists.tasks) },
        tags: { list: list(lists.tags) },
    } as unknown as ClockifyClient;
}

async function lookupFailure(pending: Promise<string>): Promise<LookupError> {
    return pending.then(
        (id) => {
            throw new Error(`resolved to ${id}`);
        },
        (error: unknown) => error as LookupError,
    );
}

function pagedRows(rows: unknown[], calls: ListCall[]): (req: ListCall) => Promise<unknown[]> {
    return async (req) => {
        calls.push(req);
        const page = Number(req.page ?? 1);
        const pageSize = Number(req["page-size"] ?? 50);
        return rows.slice((page - 1) * pageSize, page * pageSize);
    };
}

describe("resolve-refs direct entry points", () => {
    it("resolveClientId passes a 24-hex id through untouched", async () => {
        await expect(resolveClientId(clientWith({}), "ws-1", ID)).resolves.toBe(ID);
    });

    it("passes a project id through without listing, then resolves a named project", async () => {
        const calls: ListCall[] = [];
        const client = clientWith({
            projects: async (request) => {
                calls.push(request);
                return [{ id: "p-7", name: "Launch" }];
            },
        });

        await expect(resolveProjectId(client, "ws-1", ID)).resolves.toBe(ID);
        expect(calls).toEqual([]);
        await expect(resolveProjectId(client, "ws-1", "launch")).resolves.toBe("p-7");
        expect(calls).toEqual([
            expect.objectContaining({ workspaceId: "ws-1", name: "launch", page: 1, "page-size": 200 }),
        ]);
    });

    it("resolveClientId resolves a unique name case-insensitively", async () => {
        const client = clientWith({ clients: [{ id: "c-7", name: "Globex" }] });
        await expect(resolveClientId(client, "ws-1", "globex")).resolves.toBe("c-7");
    });

    it("resolveClientId throws a clear not-found error", async () => {
        await expect(resolveClientId(clientWith({ clients: [] }), "ws-1", "Nope")).rejects.toThrow(
            /client "Nope" not found/,
        );
    });

    it("treats an empty client name as missing after pagination", async () => {
        const calls: ListCall[] = [];
        const client = clientWith({ clients: pagedRows([], calls) });

        await expect(resolveClientId(client, "ws-1", "")).rejects.toThrow(
            'client "" not found in workspace',
        );
        expect(calls).toEqual([
            expect.objectContaining({ workspaceId: "ws-1", name: "", page: 1, "page-size": 200 }),
        ]);
    });

    it("resolveClientId throws a clear ambiguity error", async () => {
        const client = clientWith({
            clients: [
                { id: "c-1", name: "Dup" },
                { id: "c-2", name: "Dup" },
            ],
        });
        await expect(resolveClientId(client, "ws-1", "Dup")).rejects.toThrow(
            /multiple clients named/,
        );
        await expect(resolveClientId(client, "ws-1", "Dup")).rejects.toThrow(
            /provide the 24-character id/,
        );
    });

    it("resolveClientId finds an exact match beyond the first 200 rows", async () => {
        const calls: ListCall[] = [];
        const filler = Array.from({ length: 200 }, (_, index) => ({
            id: `c-${index}`,
            name: `Client ${index}`,
        }));
        const client = clientWith({
            clients: pagedRows([...filler, { id: "c-target", name: "Globex" }], calls),
        });

        await expect(resolveClientId(client, "ws-1", "Globex")).resolves.toBe("c-target");
        expect(calls.map((call) => call.page)).toEqual([1, 2]);
        expect(calls.every((call) => call["page-size"] === 200)).toBe(true);
    });

    it("resolveClientId detects exact-name ambiguity across pages", async () => {
        const calls: ListCall[] = [];
        const filler = Array.from({ length: 199 }, (_, index) => ({
            id: `c-${index}`,
            name: `Client ${index}`,
        }));
        const client = clientWith({
            clients: pagedRows(
                [{ id: "c-first", name: "Dup" }, ...filler, { id: "c-second", name: "Dup" }],
                calls,
            ),
        });

        await expect(resolveClientId(client, "ws-1", "Dup")).rejects.toThrow(
            /multiple clients named/,
        );
        expect(calls.map((call) => call.page)).toEqual([1, 2]);
    });

    it("resolveTaskId resolves within a project and reports the project on miss", async () => {
        const ok = clientWith({ tasks: [{ id: "tk-1", name: "QA" }] });
        await expect(resolveTaskId(ok, "ws-1", "p-1", "QA")).resolves.toBe("tk-1");
        await expect(
            resolveTaskId(clientWith({ tasks: [] }), "ws-1", "p-1", "Missing"),
        ).rejects.toThrow(/task "Missing" not found on project p-1/);
    });

    it("resolveTaskId reads the tasks from the project when the task list is closed to the role", async () => {
        const refused = new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } });
        const reads: ListCall[] = [];
        const client = (project: unknown) =>
            ({
                tasks: {
                    list: async () => {
                        throw refused;
                    },
                },
                projects: {
                    get: async (request: ListCall) => {
                        reads.push(request);
                        return project;
                    },
                },
            }) as unknown as ClockifyClient;

        await expect(resolveTaskId(client({ id: "p-1", tasks: [{ id: "tk-1", name: "QA" }] }), "ws-1", "p-1", "qa")).resolves.toBe("tk-1");
        expect(reads).toEqual([{ workspaceId: "ws-1", projectId: "p-1", hydrated: true }]);
        await expect(resolveTaskId(client({ id: "p-1", tasks: [] }), "ws-1", "p-1", "Missing")).rejects.toThrow(/task "Missing" not found on project p-1/);
        await expect(resolveTaskId(client({ id: "p-1" }), "ws-1", "p-1", "QA")).rejects.toBe(refused);
    });

    it("resolves task ids and names in scope, but rejects ambiguous task names", async () => {
        const calls: ListCall[] = [];
        const client = clientWith({
            tasks: async (request) => {
                calls.push(request);
                return [
                    { id: "task-active", name: "Deploy", archived: false },
                    { id: "task-archived", name: "Deploy", archived: true },
                ];
            },
        });

        await expect(resolveTaskId(client, "ws-1", "p-1", ID)).resolves.toBe(ID);
        expect(calls).toEqual([]);
        await expect(resolveTaskId(client, "ws-1", "p-1", "deploy")).resolves.toBe("task-active");
        expect(calls).toEqual([
            expect.objectContaining({
                workspaceId: "ws-1",
                projectId: "p-1",
                name: "deploy",
                page: 1,
                "page-size": 200,
            }),
        ]);

        await expect(
            resolveTaskId(
                clientWith({
                    tasks: [
                        { id: "task-1", name: "Deploy" },
                        { id: "task-2", name: "Deploy" },
                    ],
                }),
                "ws-1",
                "p-1",
                "Deploy",
            ),
        ).rejects.toThrow(/multiple tasks named "Deploy" on project p-1/);
    });

    it("resolveTagIds maps ids and active names in order without listing ids", async () => {
        const calls: ListCall[] = [];
        const client = clientWith({
            tags: async (request) => {
                calls.push(request);
                return [
                    { id: "t-archived", name: "Deep", archived: true },
                    { id: "t-2", name: "Deep", archived: false },
                ];
            },
        });
        await expect(resolveTagIds(client, "ws-1", [ID, "Deep"])).resolves.toEqual([
            ID,
            "t-2",
        ]);
        expect(calls).toEqual([
            expect.objectContaining({ workspaceId: "ws-1", name: "Deep", page: 1, "page-size": 200 }),
        ]);
    });

    it.each([
        ["project", resolveProjectId, "projects"],
        ["client", resolveClientId, "clients"],
    ] as const)("reports a missing and a repeated %s name in full", async (noun, resolve, key) => {
        await expect(resolve(clientWith({ [key]: [] }), "ws-1", "Acme")).rejects.toMatchObject({
            lookupState: "not_found",
            message: `${noun} "Acme" not found in workspace`,
        });
        const repeated = clientWith({ [key]: [{ id: "a", name: "Acme" }, { id: "b", name: "Acme" }] });
        await expect(resolve(repeated, "ws-1", "Acme")).rejects.toMatchObject({
            lookupState: "ambiguous",
            message: `multiple ${noun}s named "Acme"; provide the 24-character id instead`,
        });
    });

    it("reports a missing and a repeated tag name in full", async () => {
        await expect(resolveTagIds(clientWith({ tags: [] }), "ws-1", ["Deep"])).rejects.toMatchObject({
            lookupState: "not_found",
            message: 'tag "Deep" not found in workspace',
        });
        const repeated = clientWith({ tags: [{ id: "a", name: "Deep" }, { id: "b", name: "Deep" }] });
        await expect(resolveTagIds(repeated, "ws-1", ["Deep"])).rejects.toMatchObject({
            lookupState: "ambiguous",
            message: 'multiple tags named "Deep"; provide the 24-character id instead',
        });
    });

    it("ignores a row that has no id or no name", async () => {
        const client = clientWith({
            clients: [{ id: "c-1", name: "Acme" }, { name: "Acme" }, { id: "c-2" }],
        });
        await expect(resolveClientId(client, "ws-1", "Acme")).resolves.toBe("c-1");
    });

    it("returns no tag ids for an empty input without calling the API", async () => {
        const calls: ListCall[] = [];
        const client = clientWith({
            tags: async (request) => {
                calls.push(request);
                return [];
            },
        });

        await expect(resolveTagIds(client, "ws-1", [])).resolves.toEqual([]);
        expect(calls).toEqual([]);
    });

    it.each([
        ["client", () => resolveClientId(clientWith({ clients: [{ id: "c-1", name: "Acme Co" }, { id: "c-2", name: "Acme Co" }] }), "ws-1", "Acme Co"), ["c-1", "c-2"], "clk115 clients list --name 'Acme Co' --json"],
        ["task", () => resolveTaskId(clientWith({ tasks: [{ id: "tk-1", name: "QA" }, { id: "tk-2", name: "QA" }] }), "ws-1", "p 1", "QA"), ["tk-1", "tk-2"], "clk115 tasks list 'p 1' --name QA --json"],
    ] as const)("names the command that lists every %s of a repeated name", async (_noun, resolve, ids, lookup) => {
        const err = await lookupFailure(resolve());
        expect(err.lookupState).toBe("ambiguous");
        expect(err.candidates).toStrictEqual({ ids, lookup });
    });

    it("keeps at most five candidates for a repeated name", async () => {
        const rows = Array.from({ length: 7 }, (_, index) => ({ id: `c-${index}`, name: "Dup" }));
        const err = await lookupFailure(resolveClientId(clientWith({ clients: rows }), "ws-1", "Dup"));
        expect(err.candidates?.ids).toStrictEqual(["c-0", "c-1", "c-2", "c-3", "c-4"]);
    });

    describe("when the task list is closed to the role", () => {
        const refused = new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } });
        const client = (failure: unknown, project: () => Promise<unknown>) =>
            ({
                tasks: {
                    list: async () => {
                        throw failure;
                    },
                },
                projects: { get: project },
            }) as unknown as ClockifyClient;

        it("gives the ids of a repeated name alone, with no command that would be refused again", async () => {
            const err = await lookupFailure(resolveTaskId(client(refused, async () => ({ tasks: [{ id: "tk-1", name: "QA" }, { id: "tk-2", name: "QA" }] })), "ws-1", "p-1", "QA"));
            expect(err).toMatchObject({ lookupState: "ambiguous", message: 'multiple tasks named "QA" on project p-1; provide the 24-character id instead' });
            expect(err.candidates).toStrictEqual({ ids: ["tk-1", "tk-2"] });
        });

        it("reads every embedded task, however many there are", async () => {
            const tasks = Array.from({ length: 200 }, (_, index) => ({ id: `tk-${index}`, name: `Task ${index}` }));
            await expect(resolveTaskId(client(refused, async () => ({ tasks })), "ws-1", "p-1", "Task 7")).resolves.toBe("tk-7");
        });

        it("rethrows the refusal when the project read fails too", async () => {
            await expect(resolveTaskId(client(refused, async () => Promise.reject(new Error("offline"))), "ws-1", "p-1", "QA")).rejects.toBe(refused);
        });
    });

    it("rethrows a failure that is not an object as it is", async () => {
        const client = {
            tasks: {
                list: async () => {
                    // eslint-disable-next-line @typescript-eslint/only-throw-error -- the non-Error failure is the case under test
                    throw null;
                },
            },
        } as unknown as ClockifyClient;
        await expect(resolveTaskId(client, "ws-1", "p-1", "QA")).rejects.toBeNull();
    });
});
