/**
 * Runs the README and example code that other tests only compile. Each case
 * drives the snippet itself, so a claim that stops being true fails here.
 */
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyClient, resolveServiceBaseUrl, type CreateClockifyClientOptions } from "../create-client.js";

const read = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const readme = read("README.md");

/** The TypeScript code blocks under one README heading. */
function snippets(heading: string): string[] {
    const [, after] = readme.split(`\n${heading}\n`);
    if (after === undefined) throw new Error(`README has no ${heading}`);
    const section = after.split(/\n#{2,3} /)[0]!;
    return [...section.matchAll(/```typescript\n([\s\S]*?)\n```/g)].map(([, code]) => code!);
}

/** Run a snippet and return the options it gave `createClockifyClient`. */
function optionsOf(code: string, globals: object = {}): CreateClockifyClientOptions {
    let captured: CreateClockifyClientOptions | undefined;
    runInNewContext(code.replace(/^import .*$/m, ""), {
        Date,
        Math,
        console: { log() {} },
        process: { env: {} },
        createClockifyClient: (options: CreateClockifyClientOptions) => {
            captured = options;
            return {};
        },
        ...globals,
    });
    if (captured === undefined) throw new Error("the snippet created no client");
    return captured;
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("README: Logging", () => {
    const [hooksSnippet, debugSnippet] = snippets("## Logging");

    function recorder() {
        const lines: Array<{ level: string; args: unknown[] }> = [];
        const sink = (level: string) => (...args: unknown[]) => void lines.push({ level, args });
        return { lines, console: { log() {}, debug: sink("debug"), info: sink("info"), warn: sink("warn"), error: sink("error") } };
    }

    it("sends a response, a retry and a transport failure to the hooks logger", async () => {
        vi.useFakeTimers();
        const { lines, console } = recorder();
        const replies: Array<() => Response> = [
            () => new Response(null, { status: 503 }),
            () => Response.json({ id: "u" }),
            () => { throw new TypeError("connect failed"); },
        ];
        const client = createClockifyClient({
            ...optionsOf(hooksSnippet!, { console }),
            apiKey: crypto.randomUUID(),
            retryPolicy: { maxRetries: 1, jitter: 0, retryableMethods: ["GET"] },
            fetch: async () => replies.shift()!(),
        } as CreateClockifyClientOptions);

        const read = client.users.getCurrentUser();
        await vi.runAllTimersAsync();
        await read;
        await expect(client.tags.create({ workspaceId: "w", name: "n" })).rejects.toThrow();

        expect(lines.map(({ args }) => args[0])).toEqual([
            "clockify.response", "clockify.retry", "clockify.response", "clockify.error",
        ]);
        expect(lines[0]?.args[1]).toMatchObject({ method: "GET", status: 503 });
        expect(lines[2]?.args[1]).toMatchObject({ method: "GET", status: 200 });
        expect(lines[3]?.args[1]).toMatchObject({ method: "POST", error: expect.stringContaining("connect failed") });
    });

    it("reports a retry as one more response when no retryPolicy is set", async () => {
        vi.useFakeTimers();
        const { lines, console } = recorder();
        const replies = [new Response(null, { status: 503 }), Response.json({ id: "u" })];
        const client = createClockifyClient({
            ...optionsOf(hooksSnippet!, { console }),
            apiKey: crypto.randomUUID(),
            fetch: async () => replies.shift()!,
        } as CreateClockifyClientOptions);

        const read = client.users.getCurrentUser();
        await vi.runAllTimersAsync();
        await read;

        expect(lines.map(({ args }) => args[0])).toEqual(["clockify.response", "clockify.response"]);
        expect(readme).toMatch(/A retry event needs a `retryPolicy`/);
    });

    it("prints debug lines without a header or a credential-shaped query value", async () => {
        const apiKey = crypto.randomUUID();
        const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
        const client = createClockifyClient({
            ...optionsOf(debugSnippet!),
            apiKey,
            fetch: async () => Response.json({}),
        } as CreateClockifyClientOptions);

        await client.users.getCurrentUser();
        await client.fetch("https://api.clockify.me/api/v1/user?token=PRIVATE");

        const output = debug.mock.calls.flat().join("\n");
        expect(debug).toHaveBeenCalledTimes(4);
        expect(output).not.toContain(apiKey);
        expect(output).not.toContain("PRIVATE");
    });

    it("says what `logging` does: the SDK sends that logger nothing", async () => {
        const { lines, console } = recorder();
        const client = createClockifyClient({
            apiKey: crypto.randomUUID(),
            logging: { level: "debug", logger: console },
            fetch: async () => new Response(null, { status: 403 }),
        });
        await client.users.getCurrentUser().catch(() => undefined);

        expect(lines).toEqual([]);
        expect(readme).toMatch(/`logging` option\. The SDK sends it no request events/);
        expect(optionsOf(hooksSnippet!)).not.toHaveProperty("logging");
        expect(read("examples/structured-logging.ts")).not.toMatch(/^\s*logging:/m);
    });
});

describe.each([
    ["README: Custom delay", () => snippets("### Custom delay")[0]!, 60_000],
    ["examples/retry-custom.ts", () => read("examples/retry-custom.ts"), 30_000],
])("%s", (_label, code, cap) => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const delay = (header?: string): number => {
        vi.useFakeTimers({ now });
        const policy = optionsOf(code(), { Date, Math: { min: Math.min, random: () => 0.5 } }).retryPolicy;
        if (!policy || !policy.computeDelay) throw new Error("the snippet sets no computeDelay");
        return policy.computeDelay(0, new Response(null, header === undefined ? {} : { headers: { "Retry-After": header } }));
    };

    it.each([
        ["seconds", "15", 15_000],
        ["zero seconds", "0", 0],
        ["an HTTP date", new Date(now + 15_000).toUTCString(), 15_000],
    ])("waits for a Retry-After sent as %s", (_form, header, expected) => {
        expect(delay(header)).toBe(expected);
    });

    it("caps an excessive wait in either form", () => {
        expect(delay("999999")).toBe(cap);
        expect(delay(new Date(now + 999_999_000).toUTCString())).toBe(cap);
    });

    it.each([
        ["absent", undefined],
        ["empty", ""],
        ["a word", "later"],
        ["a date that passed", new Date(now - 1000).toUTCString()],
    ])("uses its own backoff when Retry-After is %s", (_form, header) => {
        const own = delay();
        expect(delay(header)).toBe(own);
        expect(own).toBeGreaterThan(0);
        expect(own).toBeLessThan(cap);
    });
});

describe("CHANGELOG: resolveServiceBaseUrl and client.fetch()", () => {
    const entry = read("CHANGELOG.md").split("\n- ").find((item) => item.includes("`resolveServiceBaseUrl"))!;
    const reportsFallback = "https://reports.api.clockify.me/v1";
    const regional = (profile: string) => ({ profile, acknowledgeUnconfirmedRegion: true });

    it.each([
        ["eu", regional("eu"), true],
        ["us", regional("us"), true],
        ["uk", regional("uk"), true],
        ["au", regional("au"), true],
        ["developer", regional("developer"), true],
        ["global", { profile: "global" }, false],
        ["subdomain", { ...regional("subdomain"), region: "eu", subdomain: "example" }, false],
    ])("states truthfully whether client.fetch() can send reports on %s", async (profile, routing, reachable) => {
        const options = routing as NonNullable<CreateClockifyClientOptions["routing"]>;
        const dispatch = vi.fn(async () => new Response());
        const client = createClockifyClient({ routing: options, apiKey: crypto.randomUUID(), fetch: dispatch } as CreateClockifyClientOptions);
        const url = `${resolveServiceBaseUrl("reports", options, reportsFallback)}/example`;

        await client.fetch(url).catch(() => undefined);

        expect(dispatch).toHaveBeenCalledTimes(reachable ? 1 : 0);
        const [shared, separate] = entry.replace(/\s+/g, " ").split(" On `global`");
        expect(separate).toBeDefined();
        expect((reachable ? shared : `\`global\`${separate}`)).toContain(`\`${profile}\``);
        expect(entry).not.toMatch(/use this to send it to another service/);
    });
});
