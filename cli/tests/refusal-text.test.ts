import { createClockifyClient } from "@apet97/clockify115-sdk";
import { afterEach, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { main } from "../src/index.js";

afterEach(() => vi.restoreAllMocks());

/** Runs a command and gives what a person or a script reads of its failure. */
async function failure(fetch: typeof globalThis.fetch, workspaceId: string, ...args: string[]) {
    const lines: string[] = [];
    const print = (line: unknown) => void lines.push(String(line));
    vi.spyOn(console, "log").mockImplementation(print);
    vi.spyOn(console, "error").mockImplementation(print);
    const code = await main(["node", "clk115", "--json", ...args], {
        loadConfig: () => ({ workspaceId }),
        buildClient: () => createClockifyClient({ apiKey: "k", maxRetries: 0, fetch }),
    });
    return { exit: code, ...JSON.parse(lines.join("\n")) as { error: string; code: string } };
}

it("names a proxy or a login page when the answer is not JSON", async () => {
    const page = async () => new Response("<html>Sign in to Contoso</html>", { headers: { "content-type": "text/html" } });
    const told = await failure(page, "w", "tags", "list");

    expect(told).toMatchObject({ exit: 1, code: "error", error: expect.stringMatching(/not JSON \(text\/html\).*login page/) });
    expect(told.error).not.toContain("Contoso");
});

it.each([
    ["a command of its own", ["tags", "create", "zz"]],
    ["a general call", ["operations", "call", "tags.create", "--body", '{"name":"zz"}']],
    ["a raw request", ["api", "POST", "/workspaces/ID/tags", "--body", '{"name":"zz"}']],
])("names the hourly limit of a Free workspace, and sends the refused write once: %s", async (_label, args) => {
    const twin = createClockifyEmulator({ plan: "FREE" });
    for (let sent = 0; sent < 30; sent++) await twin.fetch("https://api.clockify.me/api/v1/user", { headers: { "X-Api-Key": "k" } });
    const fetch = vi.fn(twin.fetch);
    const told = await failure(fetch, twin.workspaceId, ...args.map((arg) => arg.replace("/ID/", `/${twin.workspaceId}/`)));

    expect(told).toMatchObject({ code: "rate_limited", error: "Too many requests! You have reached limit of 30 requests per hour allowed on Free plan." });
    expect(fetch).toHaveBeenCalledTimes(1);
});
