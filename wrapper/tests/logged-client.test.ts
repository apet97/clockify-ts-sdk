import { inspect } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { ClockifyApiClient } from "../src/index.js";

const SECRET = "SECRET-credential";
const shown = (value: unknown) => inspect(value, { depth: null, showHidden: true });
const ok = () => vi.fn(async (_input: RequestInfo | URL) => Response.json([]));

function sentWith(fetch: ReturnType<typeof ok>, header: string) {
    return fetch.mock.calls.map(([input]) => new Request(input).headers.get(header));
}

afterEach(() => {
    vi.unstubAllEnvs();
});

describe("a logged client does not show its credential", () => {
    it.each([
        ["an API key", (fetch: typeof globalThis.fetch) => createClockifyClient({ apiKey: SECRET, fetch }), "x-api-key"],
        ["an add-on token", (fetch: typeof globalThis.fetch) => createClockifyClient({ addonToken: SECRET, fetch }), "x-addon-token"],
        ["a key in `auth`", (fetch: typeof globalThis.fetch) => new ClockifyApiClient({ auth: { apiKey: SECRET }, fetch }), "x-api-key"],
        ["a token in `auth`", (fetch: typeof globalThis.fetch) => new ClockifyApiClient({ auth: { addonToken: SECRET }, fetch }), "x-addon-token"],
    ] as const)("%s", async (_label, build, header) => {
        const fetch = ok();
        // A mock shows the calls that it recorded, so the client gets a function around it.
        const client = build((input) => fetch(input));
        await client.tags.list({ workspaceId: "w" });
        await client.fetch("/user");

        expect(sentWith(fetch, header)).toEqual([SECRET, SECRET]);
        expect(shown(client)).not.toContain(SECRET);
        expect(shown(client.tags)).not.toContain(SECRET);
        if ("health" in client) expect(shown((client as ReturnType<typeof createClockifyClient>).workspace("w"))).not.toContain(SECRET);
    });

    it("a key from the environment", () => {
        vi.stubEnv("CLOCKIFY_API_KEY", SECRET);
        expect(shown(createClockifyClient())).not.toContain(SECRET);
    });

    it("still reads a supplier for each call, and a token of one request wins", async () => {
        const fetch = ok();
        const supplier = vi.fn(() => SECRET);
        const client = new ClockifyApiClient({ addonToken: supplier, fetch: fetch as typeof globalThis.fetch });
        await client.tags.list({ workspaceId: "w" });
        await client.tags.list({ workspaceId: "w" });
        expect(supplier).toHaveBeenCalledTimes(2);

        const open = new ClockifyApiClient({ auth: false, addonToken: SECRET, fetch: fetch as typeof globalThis.fetch });
        await open.tags.list({ workspaceId: "w" }, { addonToken: "of-the-call" });
        expect(sentWith(fetch, "x-addon-token")).toEqual([SECRET, SECRET, "of-the-call"]);
    });
});
