import { describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { classifyClockifyError, classifyWriteOutcome, ClockifyResponseDecodeError } from "../errors.js";
import { runWrite } from "../write-outcome.js";

const PAGE = "<html>Sign in to Contoso</html>";
const html = () => new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
const cut = () => new Response('[{"id":"t1","na', { headers: { "content-type": "application/json" } });

function answering(reply: () => Response) {
    const fetch = vi.fn(async () => reply());
    return { client: createClockifyClient({ apiKey: "k", fetch }), fetch };
}

const rejection = (promise: PromiseLike<unknown>): Promise<unknown> =>
    Promise.resolve(promise).then(() => { throw new Error("expected a rejection"); }, (error: unknown) => error);

type Client = ReturnType<typeof createClockifyClient>;
const calls: [string, (client: Client) => PromiseLike<unknown>][] = [
    ["a list", (client) => client.tags.list({ workspaceId: "w" })],
    ["a get", (client) => client.users.getCurrentUser()],
    ["a create", (client) => client.tags.create({ workspaceId: "w", name: "t" })],
];

describe("a 2xx answer that is not JSON, with the default options", () => {
    it.each(calls)("rejects %s that a login page answers, once, and names the cause without the page", async (_label, call) => {
        const { client, fetch } = answering(html);
        const error = await rejection(call(client));

        expect(error).toBeInstanceOf(ClockifyResponseDecodeError);
        expect(error).toMatchObject({ statusCode: 200, rawResponse: { status: 200 } });
        expect((error as Error).message).toMatch(/text\/html.*proxy or a login page/);
        expect((error as Error).message).not.toContain("Contoso");
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each(calls)("rejects %s whose JSON is cut off", async (_label, call) => {
        expect(await rejection(call(answering(cut).client))).toBeInstanceOf(ClockifyResponseDecodeError);
    });

    it("leaves a create possibly committed", async () => {
        const { client } = answering(html);
        const create = () => client.tags.create({ workspaceId: "w", name: "t" });

        expect(classifyWriteOutcome(await rejection(create()))).toBe("possibly-committed");
        expect(await runWrite(create)).toMatchObject({ status: "possibly-committed", cause: "unreadable-response", statusCode: 200 });
    });

    it("keeps the general error code", async () => {
        expect(classifyClockifyError(await rejection(answering(html).client.users.getCurrentUser()))).toMatchObject({ code: "error", retryable: false });
    });

    it("says in health that the host is not healthy", async () => {
        expect(await answering(html).client.health()).toMatchObject({ ok: false, userState: "unavailable" });
    });

    it.each(["text/plain", undefined])("reads JSON with the label %s", async (type) => {
        const body = new TextEncoder().encode('[{"id":"t1"}]');
        const { client } = answering(() => new Response(body, type === undefined ? {} : { headers: { "content-type": type } }));

        expect(await client.tags.list({ workspaceId: "w" })).toEqual([{ id: "t1" }]);
    });

    it("still resolves an empty 200 with undefined", async () => {
        expect(await answering(() => new Response("")).client.tags.list({ workspaceId: "w" })).toBeUndefined();
    });

    it("still gives the text to a call that asks for tolerant decoding", async () => {
        expect(await answering(html).client.tags.list({ workspaceId: "w" }, { jsonDecoding: "tolerant" })).toBe(PAGE);
    });

    it("still gives the text of a report that was asked for as CSV", async () => {
        const { client } = answering(() => new Response("Project,Hours\nA,1\n", { headers: { "content-type": "text/csv" } }));
        const report = { dateRangeStart: "2026-06-01T00:00:00Z", dateRangeEnd: "2026-06-02T00:00:00Z", summaryFilter: { groups: ["PROJECT" as const] } };

        expect(await client.reports.summary({ workspaceId: "w", ...report, exportType: "CSV" })).toBe("Project,Hours\nA,1\n");
        expect(await rejection(client.reports.summary({ workspaceId: "w", ...report, exportType: "JSON_V1" }))).toBeInstanceOf(ClockifyResponseDecodeError);
    });
});

it("keeps the page of an HTTP error as its body", async () => {
    const client = createClockifyClient({ apiKey: "k", maxRetries: 0, fetch: async () => new Response(PAGE, { status: 502, headers: { "content-type": "text/html" } }) });

    expect(await rejection(client.tags.list({ workspaceId: "w" }))).toMatchObject({ statusCode: 502, body: PAGE });
});
