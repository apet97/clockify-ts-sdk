import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterEach, describe, expect, it, vi } from "vitest";

import { buildClient } from "../src/client.js";
import type { Services } from "../src/commands/types.js";
import { main } from "../src/index.js";

type Json = Record<string, unknown>;
type Records = Record<string, unknown>;

const id = (digit: string) => digit.repeat(24);
const [workspaceId, me, projectId, recordId, otherId] = [id("0"), id("1"), id("2"), id("3"), id("4")] as const;
const services: Services = { loadConfig: () => ({ workspaceId, apiKey: "k" }), buildClient };

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/**
 * Runs one command in a workspace that holds `records` by path. It refuses each write in `refused` (1 is the first) for its
 * rate limit, which applies nothing. `meanwhile` changes the records at each write; it gets the number of the write.
 * `answers` holds other answers, the first one for the first write.
 */
async function run(argv: string[], records: Records, { meanwhile = () => undefined, refused = [], answers = [] }: { meanwhile?: (write: number) => void; refused?: number[]; answers?: Response[] } = {}) {
    const sent: Array<{ method: string; path: string; body: Json }> = [];
    const errors: string[] = [];
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void errors.push(String(line)));
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname.replace(/^(?:\/api)?\/v1/, "").replace(`/workspaces/${workspaceId}`, "") || "/";
        if (request.method === "GET") {
            const record = records[path];
            if (record instanceof Response) return record.clone();
            return path in records ? Response.json(record) : Response.json({ message: "Not found", code: 404 }, { status: 404 });
        }
        const text = await request.text();
        sent.push({ method: request.method, path, body: text === "" ? {} : JSON.parse(text) as Json });
        const write = sent.length;
        meanwhile(write);
        const answer = answers[write - 1];
        if (answer !== undefined) return answer.clone();
        return refused.includes(write)
            ? Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "0" } })
            : Response.json({ id: path.split("/").at(-1), ...sent.at(-1)!.body });
    });
    const code = await main(["node", "clk115", "--json", ...argv], services);
    return { code, sent, reply: errors.length === 0 ? undefined : JSON.parse(errors.join("\n")) as Json };
}

const project = { id: projectId, name: "Site", billable: false, public: true, archived: false, clientId: "", color: "#000000", note: "" };
const clientRecord = { id: recordId, name: "Acme", address: null, archived: false, ccEmails: null, currencyCode: "USD", email: null, note: null };
const task = {
    id: recordId, name: "Task", projectId, assigneeId: null, assigneeIds: [], billable: false, budgetEstimate: 0, estimate: "PT0S", status: "ACTIVE", userGroupIds: [],
};
const report = { id: recordId, name: "Q3", type: "SUMMARY", isPublic: true, fixedDate: false, visibleToUsers: [], visibleToUserGroups: [] };
const filter = JSON.stringify({ dateRangeStart: "2026-07-01T00:00:00Z", dateRangeEnd: "2026-09-30T23:59:59Z", exportType: "JSON_V1" });

interface Case { argv: string[]; path: string; list?: (row: Json) => unknown; record: Json; edit: Json }

const cases: Array<[string, Case]> = [
    ["projects update", { argv: ["projects", "update", projectId, "--name", "Renamed"], path: `/projects/${projectId}`, record: project, edit: { note: "theirs" } }],
    ["projects delete", { argv: ["projects", "delete", projectId], path: `/projects/${projectId}`, record: project, edit: { note: "theirs" } }],
    ["clients update", { argv: ["clients", "update", recordId, "--note", "ours"], path: `/clients/${recordId}`, record: clientRecord, edit: { address: "theirs" } }],
    ["clients delete", { argv: ["clients", "delete", recordId], path: `/clients/${recordId}`, record: clientRecord, edit: { note: "theirs" } }],
    ["tasks update", { argv: ["tasks", "update", projectId, recordId, "--name", "Renamed"], path: `/projects/${projectId}/tasks/${recordId}`, record: task, edit: { estimate: "PT8H" } }],
    ["tasks delete", { argv: ["tasks", "delete", projectId, recordId], path: `/projects/${projectId}/tasks/${recordId}`, record: task, edit: { estimate: "PT8H" } }],
    ["tags update", { argv: ["tags", "update", recordId, "--name", "Renamed"], path: `/tags/${recordId}`, record: { id: recordId, name: "Tag", archived: false }, edit: { archived: true } }],
    ["shared-reports update", {
        argv: ["shared-reports", "update", recordId, "--name", "Renamed", "--type", "SUMMARY", "--filter", filter], path: "/shared-reports",
        list: (row) => ({ reports: [row] }), record: report, edit: { isPublic: false },
    }],
];

const common = { "/": { id: workspaceId, featureSubscriptionType: "PRO", workspaceSettings: {} }, "/user": { id: me, email: "me@example.com" } };

describe.each(cases)("%s, when a colleague changes the record while a rate limit holds the write back", (_name, { argv, path, list = (row) => row, record, edit }) => {
    const holding = (row: Json): Records => ({ ...common, [path]: list(row) });

    it("builds the write again from the record as it is now", async () => {
        const row = structuredClone(record);
        const { code, sent, reply } = await run(argv, holding(row), { refused: [1], meanwhile: () => { Object.assign(row, edit); } });
        expect(code, JSON.stringify(reply)).toBe(0);
        const before = await run(argv, holding(record));
        const after = await run(argv, holding({ ...record, ...edit }));
        // The resent body is the one that a call after the colleague's change would send.
        expect(sent[0]).toEqual(before.sent[0]);
        expect(sent[1]).toEqual(after.sent[0]);
        expect(sent[1]).not.toEqual(sent[0]);
    });

    it("says that nothing was applied when the new read fails", async () => {
        const records = holding(record);
        const { code, sent, reply } = await run(argv, records, {
            refused: [1], meanwhile: () => { records[path] = new Response("<html>", { headers: { "Content-Type": "application/json" } }); },
        });
        expect(code).toBe(1);
        expect(sent).toHaveLength(1);
        expect(reply).toMatchObject({ stage: "dispatched_rejected", replaySafe: true });
    });
});

const timers = `/user/${me}/time-entries`;
const running = (entryId: string, fields: Json = {}) => ({
    id: entryId, userId: me, workspaceId, billable: false, customFieldValues: [], description: "", projectId: null, tagIds: null, taskId: null, type: "REGULAR",
    timeInterval: { start: "2026-12-01T09:00:00Z", end: null }, ...fields,
});

describe("clk115 start, when a rate limit holds it back", () => {
    it("does not end a timer that the user started meanwhile", async () => {
        const records: Records = { ...common, [timers]: [] };
        const { code, sent, reply } = await run(["start", "ours"], records, { refused: [1], meanwhile: () => { records[timers] = [running(otherId)]; } });
        expect(code).toBe(1);
        expect(sent).toHaveLength(1);
        expect(reply).toMatchObject({ stage: "dispatched_rejected", replaySafe: true, error: expect.stringContaining(`Entry ${otherId} runs now`) as string });
    });

    it("is sent again when no timer runs", async () => {
        const { code, sent } = await run(["start", "ours"], { ...common, [timers]: [] }, { refused: [1] });
        expect(code).toBe(0);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toEqual(sent[0]);
    });
});

describe("clk115 stop, when the timer changes while a rate limit holds a write back", () => {
    const holding = (): Records => ({ ...common, [timers]: [running(recordId)] });
    const methods = (sent: Array<{ method: string }>) => sent.map(({ method }) => method);

    it.each([
        ["none runs", []],
        ["another one runs", [running(otherId)]],
    ])("sends the stop no more when %s", async (_name, now) => {
        const records = holding();
        const { code, sent, reply } = await run(["stop"], records, { refused: [1], meanwhile: () => { records[timers] = now; } });
        expect(code).toBe(1);
        expect(methods(sent)).toEqual(["PATCH"]);
        expect(reply).toMatchObject({ stage: "dispatched_rejected", replaySafe: true, error: `The running timer is not entry ${recordId}, so nothing was stopped.` });
    });

    it("sets no field when another timer runs", async () => {
        const records = holding();
        const { sent, reply } = await run(["stop", "--description", "ours"], records, { refused: [1], meanwhile: () => { records[timers] = [running(otherId)]; } });
        expect(methods(sent)).toEqual(["PUT"]);
        expect(reply).toMatchObject({ stage: "dispatched_rejected", replaySafe: true });
    });

    it("builds the fields again from the running entry as it is now, then stops it", async () => {
        const records = holding();
        const { code, sent } = await run(["stop", "--description", "ours"], records, {
            refused: [1], meanwhile: (write) => { if (write === 1) records[timers] = [running(recordId, { billable: true })]; },
        });
        expect(code).toBe(0);
        expect(methods(sent)).toEqual(["PUT", "PUT", "PATCH"]);
        expect(sent.slice(0, 2).map(({ body }) => body)).toMatchObject([{ description: "ours", billable: false }, { description: "ours", billable: true }]);
    });

    it("does not stop another timer after it set the fields", async () => {
        const records = holding();
        const { sent, reply } = await run(["stop", "--description", "ours"], records, { meanwhile: () => { records[timers] = [running(otherId)]; } });
        expect(methods(sent)).toEqual(["PUT"]);
        expect(reply).toMatchObject({ stage: "partially_applied", replaySafe: false, retryable: false });
        expect(reply?.recovery).toContain("The fields this command set before the refusal are already on the entry.");
    });
});

describe("a general call that does not name the record that it changes, when a rate limit refuses it", () => {
    const start = "2026-12-01T12:00:00Z", end = "2026-12-01T13:00:00Z";
    const entries = "/workspaces/{workspaceId}/time-entries", ofUser = `/workspaces/{workspaceId}/user/${me}/time-entries`;
    const operation = (name: string, ...options: string[]) => ["operations", "call", name, ...options];
    const body = (fields: Json) => ["--body", JSON.stringify(fields)];

    it.each([
        ["operations call timeEntries.create", operation("timeEntries.create", ...body({ start })), "running timer"],
        ["operations call timeEntries.createForUser", operation("timeEntries.createForUser", "-p", `userId=${me}`, ...body({ start })), "running timer"],
        ["operations call timeEntries.updateForUser", operation("timeEntries.updateForUser", "-p", `userId=${me}`, ...body({ end })), "running timer"],
        ["operations call invoiceItems.delete", operation("invoiceItems.delete", "-p", `invoiceId=${recordId}`, "-p", "order=2"), "invoice line"],
        ["api POST of a start", ["api", "POST", entries, ...body({ start })], "running timer"],
        ["api POST of a start with an empty end", ["api", "POST", entries, ...body({ start, end: null })], "running timer"],
        ["api POST of a start for a person", ["api", "POST", ofUser, ...body({ start })], "running timer"],
        ["api PATCH of a stop", ["api", "PATCH", ofUser, ...body({ end })], "running timer"],
        ["api DELETE of an invoice line", ["api", "DELETE", `/workspaces/{workspaceId}/invoices/${recordId}/items/2?from=cli`], "invoice line"],
    ])("%s is sent once, and the error says what to read again", async (_name, argv, record) => {
        const { code, sent, reply } = await run(argv, {}, { refused: [1] });
        expect(code).toBe(1);
        expect(sent).toHaveLength(1);
        expect(reply).toMatchObject({ code: "rate_limited_retry_after", status: 429, stage: "dispatched_rejected", replaySafe: true, retryable: false });
        expect(reply?.recovery).toBe(`Nothing was applied. The ${record} can be another one now, so read it again before you repeat this write.`);
    });

    it("knows the refusal when garbage is collected while the answer arrives", async () => {
        setFlagsFromString("--expose-gc");
        const gc = runInNewContext("gc") as () => void;
        const parts = ['{"code":429,"message":"Too many', ' requests!"}'].map((part) => new TextEncoder().encode(part));
        const answer = new Response(new ReadableStream({
            async pull(stream) {
                // Node before 22.21, and 23.0 to 24.6, cancels the body of an answer when a clone of it is collected.
                for (let turn = 0; turn < 10; turn += 1) { gc(); await new Promise((resolve) => setTimeout(resolve, 5)); }
                stream.enqueue(parts.shift()!);
                if (parts.length === 0) stream.close();
            },
        }, { highWaterMark: 0 }), { status: 429, headers: { "Content-Type": "application/json" } });
        const { reply } = await run(["api", "POST", entries, ...body({ start })], {}, { answers: [answer] });
        expect(reply).toMatchObject({ status: 429, stage: "dispatched_rejected", replaySafe: true });
    });

    it("says the same beside the headers of the answer", async () => {
        const log = vi.spyOn(console, "log");
        await run(["api", "POST", entries, ...body({ start }), "--include-headers"], {}, { refused: [1] });
        expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({ status: 429, retryable: false, recovery: expect.stringContaining("The running timer can be another one now") as string });
    });

    it.each([
        ["operations call", operation("timeEntries.create", ...body({ start, end }))],
        ["api", ["api", "POST", entries, ...body({ start, end })]],
    ])("%s with an end is no timer, so it is sent again", async (_name, argv) => {
        const { code, sent, reply } = await run(argv, {}, { refused: [1] });
        expect(code, JSON.stringify(reply)).toBe(0);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toEqual(sent[0]);
    });

    it("does not call an answer from something in front of Clockify a refusal", async () => {
        const records: Records = {};
        const { sent, reply } = await run(["api", "POST", entries, ...body({ start })], records, { answers: [Response.json({ message: "slow down" }, { status: 429 })] });
        expect(sent).toHaveLength(1);
        expect(reply).toMatchObject({ stage: "dispatched_unknown", replaySafe: false });
        expect(reply?.recovery).not.toContain("Nothing was applied");
    });
});
