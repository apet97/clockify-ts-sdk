import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { RepeatedPageError } from "../iter.js";
import {
    expenseCategoriesOf,
    findAssignment,
    findCustomField,
    findExpenseCategory,
    findHoliday,
    findTimeOffRequest,
    findUserGroup,
    listGroupMembers,
    webhooksOf,
    type LookupOptions,
} from "../lookup.js";
import { findRunningEntry, stopRunningEntry } from "../timer.js";

interface Sent {
    method: string;
    path: string;
    query: Record<string, string>;
    body: unknown;
}

function clientFor(answer: (request: Sent) => unknown, status = 200) {
    const sent: Sent[] = [];
    const traces: (string | null)[] = [];
    const client = createClockifyClient({
        apiKey: "k",
        fetch: async (input, init) => {
            const request = new Request(input, init);
            const url = new URL(request.url);
            const text = await request.text();
            const record: Sent = {
                method: request.method,
                path: url.pathname,
                query: Object.fromEntries(url.searchParams),
                body: text === "" ? undefined : JSON.parse(text),
            };
            sent.push(record);
            traces.push(request.headers.get("x-trace"));
            return Response.json(answer(record), { status });
        },
    });
    return { client, sent, traces };
}

const incomplete = (rows: object[]) => createClockifyClient({
    apiKey: "k",
    fetch: async (input, init) => new URL(new Request(input, init).url).searchParams.get("page") === "1"
        ? Response.json(rows, { headers: { "Last-Page": "false" } })
        : Response.json([{ id: "last" }], { headers: { "Last-Page": "true" } }),
});

describe("a short page before the last one", () => {
    it("proves no absence, and still finds a record that was read", async () => {
        const client = incomplete([{ id: "group" }]);
        const find = (userGroupId: string) => findUserGroup(client, { workspaceId: "ws", userGroupId });
        await expect(find("absent")).rejects.toThrow("incomplete page 1");
        expect(await find("group")).toEqual({ id: "group" });
        expect(await find("last")).toEqual({ id: "last" });
    });
});

const page = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: `id-${from + i}` }));

type Find = (client: never, ref: never, options?: LookupOptions) => Promise<{ id?: string } | undefined>;

const LISTS: ReadonlyArray<readonly [string, Find, string, (items: unknown) => unknown]> = [
    ["findHoliday", findHoliday, "holidayId", (items) => items],
    ["findCustomField", findCustomField, "customFieldId", (items) => items],
    ["findUserGroup", findUserGroup, "userGroupId", (items) => items],
    ["findExpenseCategory", findExpenseCategory, "categoryId", (categories) => ({ categories })],
    ["findTimeOffRequest", findTimeOffRequest, "requestId", (requests) => ({ requests })],
];

describe.each(LISTS)("%s", (_name, find, key, envelope) => {
    const pageOf = ({ query, body }: Sent) => Number(query.page ?? (body as { page: number }).page);
    const run = (client: unknown, id: string, options?: LookupOptions) =>
        find(client as never, { workspaceId: "w", [key]: id } as never, options);

    it("finds an item past the first page and stops there", async () => {
        const { client, sent } = clientFor((request) => envelope(page((pageOf(request) - 1) * 200, 200)));
        await expect(run(client, "id-350")).resolves.toEqual({ id: "id-350" });
        expect(sent.map(pageOf)).toEqual([1, 2]);
    });

    it("sends every page with the request options", async () => {
        const { client, traces } = clientFor((request) => envelope(page((pageOf(request) - 1) * 200, 200)));
        await run(client, "id-350", { headers: { "x-trace": "t" } });
        expect(traces).toEqual(["t", "t"]);
    });

    it("answers undefined only after the last page", async () => {
        const { client, sent } = clientFor((request) => envelope(pageOf(request) === 1 ? page(0, 200) : page(200, 3)));
        await expect(run(client, "missing")).resolves.toBeUndefined();
        // The fields of users are in a list of their own.
        expect(sent.map(pageOf)).toEqual(key === "customFieldId" ? [1, 2, 1, 2] : [1, 2]);
    });

    it("answers undefined when a list without pages holds exactly one page", async () => {
        const { client } = clientFor(() => envelope(page(0, 200)));
        const paged = key !== "holidayId" && key !== "customFieldId";
        await (paged
            ? expect(run(client, "missing")).rejects.toThrow(RepeatedPageError)
            : expect(run(client, "missing")).resolves.toBeUndefined());
        await expect(run(client, "id-199")).resolves.toEqual({ id: "id-199" });
    });

    it("answers undefined when a list without pages holds more rows than one page", async () => {
        const { client } = clientFor(() => envelope(page(0, 201)));
        const paged = key !== "holidayId" && key !== "customFieldId";
        await (paged
            ? expect(run(client, "missing")).rejects.toThrow("incomplete page 1")
            : expect(run(client, "missing")).resolves.toBeUndefined());
        await expect(run(client, "id-200")).resolves.toEqual({ id: "id-200" });
    });

    it.each([3, 201])("does not take %i rows of a partial answer for the whole list", async (count) => {
        const { client } = clientFor(() => envelope(page(0, count)), 206);
        await expect(run(client, "missing")).rejects.toThrow("incomplete page 1");
    });

    it("passes on a failure of the request", async () => {
        const { client } = clientFor(() => envelope(page(0, 1)), 404);
        await expect(run(client, "missing")).rejects.toMatchObject({ statusCode: 404 });
    });

    it("fails instead of answering when the page limit stops the search", async () => {
        const { client, sent } = clientFor((request) => envelope(page((pageOf(request) - 1) * 200, 200)));
        await expect(run(client, "missing", { maxPages: 2 })).rejects.toThrow(
            "Lookup of missing stopped after 2 pages; the result is unknown.",
        );
        expect(sent).toHaveLength(2);
    });
});

it("finds a custom field of users, which the list without entity-type leaves out", async () => {
    // directory-custom-field-use.json rows 7 and 19.
    const { client, sent } = clientFor(({ query }) => [query["entity-type"] === "USER" ? { id: "size", entityType: "USER" } : { id: "note", entityType: "TIMEENTRY" }]);
    const find = (customFieldId: string) => findCustomField(client, { workspaceId: "w", customFieldId });
    await expect(find("size")).resolves.toEqual({ id: "size", entityType: "USER" });
    expect(sent.splice(0).map(({ query }) => query["entity-type"])).toEqual([undefined, "USER"]);
    await expect(find("note")).resolves.toEqual({ id: "note", entityType: "TIMEENTRY" });
    expect(sent).toHaveLength(1);
});

it("finds an assignment that the pages without a sort leave out", async () => {
    // As in live-assignments-order.json rows 39 to 42 and 66 to 69: without a sort one assignment comes on two pages and another on none.
    const rows = page(0, 250);
    const { client, sent } = clientFor(({ query }) => rows.slice((Number(query.page) - 1) * 200, Number(query.page) * 200)
        .map((row) => (query["sort-column"] !== "ID" && row.id === "id-230" ? { id: "id-30" } : row)));
    const window = { start: "2026-01-01T00:00:00Z", end: "2026-02-01T00:00:00Z" };
    await expect(findAssignment(client, { workspaceId: "w", assignmentId: "id-230", ...window })).resolves.toEqual({ id: "id-230" });
    expect(sent.map(({ query }) => query)).toMatchObject([{ page: "1", ...window }, { page: "2", ...window }]);
});

it("asks the time-off search for requests of every status", async () => {
    const { client, sent } = clientFor(() => ({ requests: [{ id: "r" }] }));
    await findTimeOffRequest(client, { workspaceId: "w", requestId: "r" });
    expect(sent[0]).toMatchObject({ method: "POST", body: { statuses: ["ALL"], page: 1, pageSize: 200 } });
});

it("treats a time-off search without requests as empty", async () => {
    const { client } = clientFor(() => ({ count: 0 }));
    await expect(findTimeOffRequest(client, { workspaceId: "w", requestId: "r" })).resolves.toBeUndefined();
});

it.each([{}, { nope: 1 }, { count: 3 }, { count: 0, requests: {} }, { requests: null }])(
    "does not take a time-off search answered with %j for an empty one",
    async (response) => {
        const { client } = clientFor(() => response);
        await expect(findTimeOffRequest(client, { workspaceId: "w", requestId: "r" })).rejects.toThrow(
            "The time-off requests response is not a list.",
        );
    },
);

describe.each([
    ["expenseCategoriesOf", expenseCategoriesOf, "categories"],
    ["webhooksOf", webhooksOf, "webhooks"],
] as const)("%s", (_name, of, key) => {
    const items = [{ id: "a" }];
    it("reads a list with or without its envelope", () => {
        expect(of(items as never)).toBe(items);
        expect(of({ [key]: items } as never)).toBe(items);
        expect(of({ [key]: [] } as never)).toEqual([]);
    });

    it.each([undefined, null, { [key]: "text" }, { [key]: null }, "text", 1])("refuses %j", (response) => {
        expect(() => of(response as never)).toThrow("response is not a list.");
    });
});

it("reads a webhook envelope without its list as empty, and refuses one for categories", () => {
    expect(webhooksOf({ workspaceWebhookCount: 0 })).toEqual([]);
    expect(() => expenseCategoriesOf({ count: 0 })).toThrow("response is not a list.");
});

describe("listGroupMembers", () => {
    const ref = { workspaceId: "w", userGroupId: "g" };

    it("reads every page of the users filter", async () => {
        const { client, sent } = clientFor(({ body }) => {
            const { page: number } = body as { page: number };
            return number === 1 ? page(0, 200) : page(200, 3);
        });
        await expect(listGroupMembers(client, ref)).resolves.toHaveLength(203);
        expect(sent).toEqual(
            [1, 2].map((number) => ({
                method: "POST",
                path: "/api/v1/workspaces/w/users/info",
                query: {},
                body: { userGroups: ["g"], page: number, pageSize: 200 },
            })),
        );
    });

    it("sends every page with the request options", async () => {
        const { client, traces } = clientFor(({ body }) => page(0, (body as { page: number }).page === 1 ? 200 : 0));
        await listGroupMembers(client, ref, { headers: { "x-trace": "t" } });
        expect(traces).toEqual(["t", "t"]);
    });

    it("refuses a short page before the last one", async () => {
        const client = createClockifyClient({
            apiKey: "k",
            fetch: async (input, init) => {
                const { page: number } = await new Request(input, init).json() as { page: number };
                return Response.json([{ id: `member-${number}` }], { headers: { "Last-Page": String(number === 2) } });
            },
        });
        await expect(listGroupMembers(client, ref)).rejects.toThrow("Page 1 of the members of group g is incomplete.");
    });

    it("refuses to return part of a group", async () => {
        const { client } = clientFor(({ body }) => page((body as { page: number }).page * 200, 200));
        await expect(listGroupMembers(client, ref, { maxPages: 2 })).rejects.toThrow("more members than 2 pages");
    });
});

describe("the running timer", () => {
    const running = { id: "e", userId: "u", timeInterval: { start: "2026-01-01T09:00:00Z", end: null } };
    const ref = { workspaceId: "w", userId: "u" };

    it("is looked up for one user", async () => {
        const { client, sent } = clientFor(() => [running]);
        await expect(findRunningEntry(client, ref)).resolves.toEqual(running);
        expect(sent).toEqual([
            {
                method: "GET",
                path: "/api/v1/workspaces/w/user/u/time-entries",
                query: { "in-progress": "true", "page-size": "1" },
                body: undefined,
            },
        ]);
    });

    it.each([
        ["another user's entry", { ...running, userId: "v" }],
        ["a finished entry", { ...running, timeInterval: { start: "s", end: "e" } }],
        ["an entry without an id", { ...running, id: "" }],
        ["an entry without an owner", { id: "e" }],
    ])("is not %s", async (_label, entry) => {
        const { client, sent } = clientFor(() => [entry]);
        await expect(findRunningEntry(client, ref)).resolves.toBeUndefined();
        await expect(stopRunningEntry(client, ref)).resolves.toEqual({ running: false });
        expect(sent.every(({ method }) => method === "GET")).toBe(true);
    });

    it("is found and stopped with the request options", async () => {
        const { client, traces } = clientFor(({ method }) => (method === "GET" ? [running] : running));
        await stopRunningEntry(client, ref, { headers: { "x-trace": "t" } });
        expect(traces).toEqual(["t", "t"]);
    });

    it("sends the stop again after Clockify's own 429, which applied nothing", async () => {
        const stops: string[] = [];
        const client = createClockifyClient({
            apiKey: "k",
            retryPolicy: false,
            fetch: async (input, init) => {
                const request = new Request(input, init);
                if (request.method === "GET") return Response.json([running]);
                stops.push(request.method);
                return stops.length === 1
                    ? Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "0" } })
                    : Response.json(running);
            },
        });
        await expect(stopRunningEntry(client, ref)).resolves.toMatchObject({ running: true, entry: { id: running.id } });
        expect(stops).toHaveLength(2);
    });

    it.each([
        ["none runs", []],
        ["another one runs", [{ ...running, id: "later" }]],
    ])("sends no stop again when the timer was stopped by hand during the pause and %s", async (_name, after) => {
        const stops: string[] = [];
        const client = createClockifyClient({
            apiKey: "k",
            retryPolicy: false,
            fetch: async (input, init) => {
                const request = new Request(input, init);
                if (request.method === "GET") return Response.json(stops.length === 0 ? [running] : after);
                stops.push(request.method);
                return Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "0" } });
            },
        });
        await expect(stopRunningEntry(client, ref)).resolves.toEqual({ running: false });
        expect(stops).toHaveLength(1);
    });

    it("needs a user", async () => {
        const { client, sent } = clientFor(() => [running]);
        await expect(findRunningEntry(client, { workspaceId: "w", userId: " " })).rejects.toThrow("userId");
        expect(sent).toEqual([]);
    });

    it.each([
        [new Date("2026-01-01T10:00:00Z"), "2026-01-01T10:00:00.000Z"],
        ["2026-01-01T10:00:00Z", "2026-01-01T10:00:00Z"],
    ])("stops at %s on the route Clockify serves", async (end, sentEnd) => {
        const { client, sent } = clientFor(({ method }) => (method === "GET" ? [running] : { id: "e", description: "x" }));
        await expect(stopRunningEntry(client, { ...ref, end })).resolves.toEqual({
            running: true,
            entry: { id: "e", description: "x" },
        });
        expect(sent[1]).toEqual({
            method: "PATCH",
            path: "/api/v1/workspaces/w/user/u/time-entries",
            query: {},
            body: { end: sentEnd },
        });
    });

    it("stops now unless told otherwise, and keeps the id when the answer has none", async () => {
        const before = Date.now();
        const { client, sent } = clientFor(({ method }) => (method === "GET" ? [running] : {}));
        await expect(stopRunningEntry(client, ref)).resolves.toEqual({ running: true, entry: { id: "e" } });
        const raced = clientFor(({ method }) => (method === "GET" ? [running] : { id: "other" }));
        await expect(stopRunningEntry(raced.client, ref)).resolves.toEqual({ running: true, entry: { id: "other" } });
        for (const answer of [null, { id: "" }, { id: null }]) {
            const other = clientFor(({ method }) => (method === "GET" ? [running] : answer));
            await expect(stopRunningEntry(other.client, ref)).resolves.toEqual({ running: true, entry: { id: "e" } });
        }
        const empty = createClockifyClient({
            apiKey: "k",
            fetch: async (input, init) =>
                new Request(input, init).method === "GET" ? Response.json([running]) : new Response(null, { status: 204 }),
        });
        await expect(stopRunningEntry(empty, ref)).resolves.toEqual({ running: true, entry: { id: "e" } });
        const end = Date.parse((sent[1]?.body as { end: string }).end);
        expect(end).toBeGreaterThanOrEqual(before);
        expect(end).toBeLessThanOrEqual(Date.now());
    });
});
