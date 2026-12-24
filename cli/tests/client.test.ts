import { describe, expect, it, vi } from "vitest";

import {
    buildClient,
    buildRoutingOptions,
    unconfirmedRegionNotice,
} from "../src/client.js";
import type { CliConfig } from "../src/config.js";
import { UsageError } from "../src/failure.js";
import { main } from "../src/index.js";

const base: CliConfig = { apiKey: "k", workspaceId: "ws" };

describe("the API key", () => {
    it.each(["made\nup", "made\u0000up", "made\u2028up"])("is refused before anything is sent, without being repeated, when no header can carry it: %j", async (apiKey) => {
        const refused = buildClient({ ...base, apiKey });
        await expect(refused).rejects.toThrow(UsageError);
        await expect(refused).rejects.toThrow(/^The API key has a character that no request header can carry\. Provide the key exactly as Clockify shows it\.$/);
    });

    it("may end in a line break, which a header drops", async () => {
        expect(await buildClient({ ...base, apiKey: "k\n" })).toBeDefined();
    });
});

describe("a server that accepts the request and never answers", () => {
    it.each([
        ["a list ends after three tries of 30 seconds", ["tags", "list"], 3],
        ["a report, which can run for minutes, still waits", ["reports", "summary"], 1],
    ])("%s", async (_name, args, tries) => {
        vi.useFakeTimers({ now: new Date("2026-12-16T12:00:00Z") });
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        let hanging = 0;
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
            const request = new Request(input, init);
            if (request.url.endsWith("/user")) return Response.json({ settings: { timeZone: "UTC", weekStart: "MONDAY" } });
            hanging += 1;
            return new Promise((_resolve, reject) => { request.signal.addEventListener("abort", () => { reject(request.signal.reason as Error); }); });
        });
        try {
            let code: number | undefined;
            void main(["node", "clk115", "--json", ...args], { loadConfig: () => base, buildClient }).then((exit) => { code = exit; });
            // The SDK loads its parts on the first call, which takes real time.
            await vi.waitFor(() => { expect(hanging).toBe(1); }, { timeout: 20_000 });
            await vi.advanceTimersByTimeAsync(120_000);

            expect(hanging).toBe(tries);
            expect(code).toBe(tries === 1 ? undefined : 1);
            if (tries > 1) expect(String(error.mock.lastCall?.[0])).toMatch(/timed out/i);
        } finally {
            vi.useRealTimers();
            vi.restoreAllMocks();
        }
    });
});

describe("buildClient base URL allowlist (H1)", () => {
    it("rejects an arbitrary --base-url / CLOCKIFY_BASE_URL host by default", async () => {
        await expect(buildClient({ ...base, baseUrl: "https://evil.example.com/api/v1" })).rejects.toThrow(
            /not an allowlisted Clockify host/,
        );
    });

    it("rejects an http:// base URL (must be HTTPS for non-loopback)", async () => {
        await expect(buildClient({ ...base, baseUrl: "http://api.clockify.me/api/v1" })).rejects.toThrow(
            /https:\/\//,
        );
    });

    it("allows the production Clockify host", async () => {
        const client = await buildClient({ ...base, baseUrl: "https://api.clockify.me/api/v1" });
        expect(client).toBeDefined();
    });

    it("allows a loopback test/mock base URL", async () => {
        const client = await buildClient({ ...base, baseUrl: "http://127.0.0.1:19091/api/v1" });
        expect(client).toBeDefined();
    });

    it("allows building with no base URL override (default Clockify host)", async () => {
        const client = await buildClient(base);
        expect(client).toBeDefined();
    });

    it("stays strict: CLI does not silently opt in to arbitrary HTTPS hosts", async () => {
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        await expect(buildClient({ ...base, baseUrl: "https://attacker.test/api/v1" })).rejects.toThrow(
            /not an allowlisted Clockify host/,
        );
        expect(warnSpy).not.toHaveBeenCalled();
        warnSpy.mockRestore();
    });
});

describe("buildClient routing (ROUTE-002/P02-08)", () => {
    it("builds a client for the default (no region set)", async () => {
        const client = await buildClient(base);
        expect(client).toBeDefined();
    });

    it("builds a client for an approved region", async () => {
        const client = await buildClient({ ...base, region: "eu" });
        expect(client).toBeDefined();
    });

    it("builds a client for a region + subdomain", async () => {
        const client = await buildClient({ ...base, region: "eu", subdomain: "acme" });
        expect(client).toBeDefined();
    });

    it("routes an approved region to its regional host", async () => {
        const dispatch = vi
            .fn<typeof fetch>()
            .mockImplementation(
                async () =>
                    new Response("{}", {
                        status: 200,
                        headers: { "content-type": "application/json" },
                    }),
            );
        vi.stubGlobal("fetch", dispatch);
        try {
            const client = await buildClient({ ...base, region: "eu" });
            await client.users.getCurrentUser();
            const [input, init] = dispatch.mock.calls[0] as Parameters<typeof fetch>;
            expect(new URL(new Request(input, init).url).host).toBe("euc1.clockify.me");
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("words each --region/--subdomain usage error exactly", async () => {
        const failure = async (region: string | undefined, subdomain: string | undefined, baseUrl?: string): Promise<unknown> => {
            try {
                await buildRoutingOptions(region, subdomain, baseUrl);
            } catch (error) {
                return error;
            }
            return undefined;
        };
        const usage = (message: string) => expect.objectContaining({ constructor: UsageError, message });
        expect(await failure(undefined, "acme")).toEqual(usage('--subdomain requires --region (got undefined). Provide one of: eu, us, uk, au.'));
        expect(await failure("developer", "acme")).toEqual(usage('--subdomain requires --region (got "developer"). Provide one of: eu, us, uk, au.'));
        expect(await failure("mars", undefined)).toEqual(usage('Unrecognized Clockify region "mars". Provide one of global, eu, us, uk, au, developer.'));
        expect(await failure("eu", undefined, "https://example.test")).toEqual(
            usage("clk115: --region/--subdomain and --base-url configure the same thing two different ways; provide only one of them."),
        );
    });

    it("maps --region/--subdomain onto the routing profile shapes", async () => {
        expect(await buildRoutingOptions(undefined, undefined)).toBeUndefined();
        expect(await buildRoutingOptions("global", undefined)).toEqual({ profile: "global" });
        expect(await buildRoutingOptions("eu", undefined)).toEqual({ profile: "eu" });
        expect(await buildRoutingOptions("eu", "acme")).toEqual({
            profile: "subdomain",
            region: "eu",
            subdomain: "acme",
        });
    });

    it("names a profile that was not checked live, and stays silent for global and developer", () => {
        expect(unconfirmedRegionNotice(undefined)).toBeUndefined();
        expect(unconfirmedRegionNotice({ profile: "global" })).toBeUndefined();
        expect(unconfirmedRegionNotice({ profile: "developer" })).toBeUndefined();
        expect(unconfirmedRegionNotice({ profile: "eu", acknowledgeUnconfirmedRegion: true })).toMatch(
            /documented "eu".* Only the global and developer profiles have been checked live;/,
        );
        expect(
            unconfirmedRegionNotice({
                profile: "subdomain",
                region: "eu",
                subdomain: "acme",
                acknowledgeUnconfirmedRegion: true,
            }),
        ).toMatch(/acme \(eu\)/);
    });

    it("writes the unconfirmed-profile notice to stderr, never stdout", async () => {
        const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
        const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
        try {
            await buildClient({ ...base, region: "developer" });
            expect(stderr).not.toHaveBeenCalled();
            await buildClient({ ...base, region: "eu" });
            expect(stderr).toHaveBeenCalledWith(expect.stringContaining('documented "eu"'));
            expect(stdout).not.toHaveBeenCalled();
        } finally {
            stderr.mockRestore();
            stdout.mockRestore();
        }
    });


    it("rejects an unrecognized --region value", async () => {
        await expect(buildClient({ ...base, region: "mars" })).rejects.toThrow(
            /unrecognized|unknown/i,
        );
    });

    it("rejects --subdomain without --region", async () => {
        await expect(buildClient({ ...base, subdomain: "acme" })).rejects.toThrow(/--region/);
    });

    it("rejects --subdomain paired with a region that has no regional prefix (global)", async () => {
        await expect(buildClient({ ...base, region: "global", subdomain: "acme" })).rejects.toThrow(
            /--region/,
        );
    });

    it("rejects a conflicting --region and --base-url on the same invocation", async () => {
        await expect(
            buildClient({ ...base, region: "eu", baseUrl: "https://api.clockify.me/api/v1" }),
        ).rejects.toThrow(/--region.*--base-url|--base-url.*--region/i);
    });
});
