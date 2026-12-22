import { describe, expect, it, onTestFinished } from "vitest";

import { seedWorkspace, type SeedWorkspaceOptions } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { matchingReportEntries } from "../internal/report-entries.js";
import type { ReportFilters } from "../report-query.js";

const day = { start: "2026-12-15T00:00:00Z", end: "2026-12-16T00:00:00Z" };
const interval = { start: "2026-10-01T12:00:00Z", end: "2026-10-01T12:15:00Z" };
const id = (value: number) => value.toString(16).padStart(24, "0");

async function setup(options: SeedWorkspaceOptions = {}) {
    const mock = seedWorkspace(options);
    onTestFinished(() => mock.close());
    const client = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen(), retryPolicy: false });
    const ws = client.workspace(mock.workspaceId);
    async function read(filters: ReportFilters, window = day) {
        const rows = [];
        for await (const entry of matchingReportEntries(ws, window, filters)) rows.push(entry);
        return rows;
    }
    return { mock, ws, read };
}

describe("independent entry selection for report reconciliation", () => {
    it.each([
        ["DST spring forward", "2026-03-08T08:00:00Z", "2026-03-09T07:00:00Z"],
        ["DST fall back", "2026-11-01T07:00:00Z", "2026-11-02T08:00:00Z"],
    ])("keeps the exact half-open Los Angeles day across %s", async (label, start, end) => {
        const prior = new Date(Date.parse(start) - 1).toISOString();
        const { read, mock } = await setup({
            scenarios: ["dst"],
            seed: { entries: [
                { description: "Overlaps", timeInterval: { start: prior, end } },
                { description: "First", timeInterval: { start, end: null } },
                { description: "Next day", timeInterval: { start: end } },
            ] },
        });
        const rows = await read({ users: [mock.userId] }, { start, end });
        expect(rows.map((row) => row.description)).toEqual([label, "First"]);
        expect(rows[1]?.timeInterval.end).toBeNull();
    });

    it("refuses to compare a report with an entry list that has a short page before the last one", async () => {
        const user = id(1);
        const ws = createClockifyClient({
            apiKey: "mock", retryPolicy: false,
            fetch: async (input, init) => {
                const last = new URL(new Request(input, init).url).searchParams.get("page") !== "1";
                return Response.json([{ id: id(last ? 3 : 2), userId: user, workspaceId: id(9), timeInterval: interval }],
                    { headers: { "Last-Page": String(last) } });
            },
        }).workspace(id(9));
        await expect(matchingReportEntries(ws, day, { users: [user] }).next()).rejects.toThrow("Page 1 is incomplete");
    });

    it("uses any selected value in each group and intersects active and archived project links with explicit projects", async () => {
        const row = {
            description: "Review ČAJ sample", timeInterval: interval, projectId: id(10),
            tagIds: [id(30), id(31)], taskId: id(40), billable: false,
        };
        const { read, mock } = await setup({ seed: {
            clients: [{ id: id(20), archived: true }, { id: id(21) }],
            projects: [
                { id: id(10), clientId: id(20), archived: true },
                { id: id(11), clientId: id(21) },
                { id: id(12), clientId: id(20) },
                { id: id(13), clientId: id(22) },
            ],
            entries: [
                row, { ...row, projectId: id(11), description: "Active čaj", taskId: id(41), tagIds: [id(32)] },
                { ...row, projectId: id(12) }, { ...row, projectId: id(13) }, { ...row, projectId: null },
                { ...row, description: "Other" }, { ...row, billable: true }, { ...row, taskId: id(42) },
                { ...row, tagIds: [id(30)] }, { ...row, tagIds: null }, { ...row, taskId: null },
            ],
        } });
        const rows = await read({
            users: [mock.userId], projects: [id(10), id(11), id(13)], clients: [id(21), id(20)],
            tasks: [id(41), id(40)], tags: [id(32), id(31)], billable: false, description: "čaj",
        }, interval);
        expect(rows.map((item) => item.description).sort()).toEqual(["Active čaj", "Review ČAJ sample"]);
        expect(await read({ clients: [id(20)], projects: [id(11)] }, interval)).toEqual([]);
    });

    it("distinguishes empty text, whitespace and missing data, including an absent billable flag", async () => {
        const { read, mock } = await setup({ seed: { entries: [
            { timeInterval: interval, description: "", billable: false },
            { timeInterval: interval, description: " ", billable: true },
            { timeInterval: interval, description: "No flag" },
            { timeInterval: interval },
        ] } });
        delete mock.state.entries.at(-1)!.description;
        const users = [mock.userId];
        expect(await read({ users, withoutDescription: false }, interval)).toHaveLength(4);
        for (const filter of [{ withoutDescription: true }, { billable: false }]) {
            expect((await read({ users, ...filter }, interval)).map((row) => row.description)).toEqual([""]);
        }
        expect((await read({ users, description: "FLAG" }, interval)).map((row) => row.description)).toEqual(["No flag"]);
        expect(await read({ users, tags: [id(88)] }, interval)).toEqual([]);
    });

    it("keeps entry rates intact and needs no project lookup for direct project IDs", async () => {
        const { read, mock } = await setup({ scenarios: ["multiple-currencies"] });
        const euro = mock.state.projects.find((project) => project.name === "EUR support")!;
        const rows = await read(
            { users: [mock.userId], projects: [String(euro.id)], billable: true },
            { start: "2026-12-14T00:00:00Z", end: day.start },
        );
        expect(rows).toMatchObject([{ description: "Currency EUR", hourlyRate: { currency: "EUR", amount: 7500 } }]);
        expect(mock.requests).toHaveLength(1);
    });

    it("scans the paged roster once per user including inactive people and stays in the workspace", async () => {
        const { mock, read } = await setup();
        const [own, other] = mock.state.users;
        other!.status = "INACTIVE";
        mock.state.users.splice(1, 0, ...Array.from({ length: 199 }, () => ({ ...own })));
        const rows = await read({});
        expect(rows.map((row) => row.userId)).toEqual([mock.userId, mock.fixtures.otherUserId]);
        expect(mock.requests.every(({ method, path }) => method === "GET" && path.startsWith("/workspaces/" + mock.workspaceId + "/"))).toBe(true);
    });

    it("fetches later entry pages on demand and never counts a selected user twice", async () => {
        const entries = Array.from({ length: 205 }, (_, index) => ({ description: `Item ${index}`, timeInterval: interval }));
        const { mock, ws } = await setup({ seed: { entries } });
        const rows = matchingReportEntries(ws, interval, { users: [mock.userId, mock.userId] });
        expect(mock.requests).toHaveLength(0);
        // Of entries with the same start, Clockify lists the last created first (probe-entry-list.json).
        const listed = entries.map((entry) => entry.description).reverse();
        expect((await rows.next()).value).toMatchObject({ description: listed[0] });
        expect(mock.requests).toHaveLength(1);
        const rest = [];
        for await (const entry of rows) rest.push(entry.description);
        expect(rest).toEqual(listed.slice(1));
        expect(mock.requests.every(({ path }) => path.includes("/user/" + mock.userId + "/time-entries?"))).toBe(true);
    });

    it("does not need the roster for selected users, and never treats refused reads as a zero", async () => {
        const restricted = await setup({ role: "member", profile: "e" });
        expect(await restricted.read({ users: [restricted.mock.userId] })).toHaveLength(1);
        await expect(restricted.read({})).rejects.toMatchObject({ statusCode: 403 });
        const partial = await setup({ role: "member", profile: "d" });
        await expect(partial.read({})).rejects.toMatchObject({ statusCode: 403 });
    });

    it("rejects malformed roster IDs before another request and catches workspace mismatches", async () => {
        const { read, mock } = await setup();
        mock.state.users[0]!.id = "..";
        await expect(read({})).rejects.toThrow(/user ID/);
        expect(mock.requests).toHaveLength(1);
        mock.state.entries[0]!.workspaceId = id(999);
        await expect(read({ users: [mock.userId] })).rejects.toThrow(/workspace/);
        mock.state.projects[0]!.workspaceId = id(999);
        await expect(read({ clients: [String(mock.state.projects[0]!.clientId)] })).rejects.toThrow(/workspace/);
    });
});
