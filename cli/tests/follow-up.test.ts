import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMockClockifyServer, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
import { buildClient, buildRoutingOptions } from "../src/client.js";
import { loadConfig } from "../src/config.js";
import type { CredentialStore } from "../src/credentials.js";
import { main } from "../src/index.js";
import { followUpSelectors } from "../src/receipt.js";

// A follow-up command a receipt prints must address the same workspace, profile and host when it is run later, in a
// shell whose defaults point somewhere else.

const store: CredentialStore = {
    name: "a test store",
    get: async () => "made-up-key-for-follow-up-tests",
    set: async () => undefined,
    delete: async () => false,
};
const services = { loadConfig, buildClient: (config: Parameters<typeof buildClient>[0], command?: Parameters<typeof buildClient>[1]) => buildClient(config, command, () => store) };

let mine: MockClockifyServer;
let other: MockClockifyServer;
let home: string;
let logged: string[];

beforeEach(async () => {
    mine = createMockClockifyServer({ workspaceId: "aaaaaaaaaaaaaaaaaaaaaaaa" });
    other = createMockClockifyServer({ workspaceId: "bbbbbbbbbbbbbbbbbbbbbbbb" });
    const [mineUrl, otherUrl] = [await mine.listen(), await other.listen()];
    home = mkdtempSync(path.join(tmpdir(), "clk115-follow-up-"));
    writeFileSync(
        path.join(home, ".clockifyrc.json"),
        JSON.stringify({
            profile: "other",
            profiles: { work: { workspaceId: mine.workspaceId, baseUrl: mineUrl }, other: { workspaceId: other.workspaceId, baseUrl: otherUrl } },
        }),
    );
    for (const name of ["CLOCKIFY_API_KEY", "CLOCKIFY_WORKSPACE_ID", "CLOCKIFY_BASE_URL", "CLOCKIFY_PROFILE", "CLOCKIFY_REGION", "CLOCKIFY_SUBDOMAIN"]) vi.stubEnv(name, undefined);
    vi.stubEnv("CLOCKIFY_HOME", home);
    logged = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
        logged.push(String(msg ?? ""));
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
    await Promise.all([mine.close(), other.close()]);
});

/** Splits a printed command the way a POSIX shell would for the quoting the CLI emits. */
function argvOf(command: string): string[] {
    return [...command.matchAll(/'((?:[^']|'"'"')*)'|(\S+)/g)].map((match) => (match[1] !== undefined ? match[1].replaceAll("'\"'\"'", "'") : match[2]!));
}

async function run(argv: string[]) {
    const code = await main(["node", ...argv], services);
    return { code, receipt: JSON.parse(logged[logged.length - 1] ?? "{}") as { next?: Array<{ command: string }>; ids?: Record<string, string> } };
}

describe("a follow-up command printed by a receipt", () => {
    it("stops the timer it started, in the same workspace, when the shell's defaults point elsewhere", async () => {
        const started = await run(["clk115", "--json", "--profile", "work", "start", "Focus"]);
        expect(started.code).toBe(0);
        const command = started.receipt.next?.[0]?.command ?? "";
        expect(command).toMatch(/^clk115 /);
        expect(command).not.toContain("made-up-key");

        // Another shell: the default profile and an exported workspace point at the other workspace.
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", other.workspaceId);
        const stopped = await run(argvOf(command));

        expect(stopped.code).toBe(0);
        expect(stopped.receipt.ids?.entryId).toBe(started.receipt.ids?.entryId);
        expect(other.requests).toEqual([]);
        const entry = (mine.state.entries as Array<{ id: string; timeInterval: { end: string | null } }>).find((item) => item.id === started.receipt.ids?.entryId);
        expect(entry?.timeInterval.end).toBeTruthy();
    });

    it("keeps an explicit --workspace over the profile's own workspace", async () => {
        // A profile on the same host whose own workspace is another one; the command names this workspace.
        const rc = path.join(home, ".clockifyrc.json");
        const config = JSON.parse(readFileSync(rc, "utf8")) as { profiles: Record<string, { workspaceId: string; baseUrl: string }> };
        const profileWorkspace = "cccccccccccccccccccccccc";
        config.profiles.split = { workspaceId: profileWorkspace, baseUrl: config.profiles.work!.baseUrl };
        writeFileSync(rc, JSON.stringify(config));
        const override = mine.workspaceId;
        const started = await run(["clk115", "--json", "--profile", "split", "--workspace", override, "start", "Focus"]);
        expect(started.code).toBe(0);
        const command = started.receipt.next?.[0]?.command ?? "";
        expect(argvOf(command)).toEqual(expect.arrayContaining(["--profile", "split", "--workspace", override]));

        // Another shell: the exported workspace is the profile's own.
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", profileWorkspace);
        const before = mine.requests.length;
        const stopped = await run(argvOf(command));

        expect(stopped.code).toBe(0);
        expect(stopped.receipt.ids?.entryId).toBe(started.receipt.ids?.entryId);
        const paths = mine.requests.slice(before).map((request) => request.path).filter((requested) => requested.startsWith("/workspaces/"));
        expect(paths.length).toBeGreaterThan(0);
        expect(paths.filter((requested) => !requested.startsWith(`/workspaces/${override}/`))).toEqual([]);
        expect(other.requests).toEqual([]);
    });

    it("looks the stopped entry up by its ID, in the same workspace", async () => {
        await run(["clk115", "--json", "--profile", "work", "start", "Focus"]);
        const stopped = await run(["clk115", "--json", "--profile", "work", "stop"]);
        const command = stopped.receipt.next?.[0]?.command ?? "";

        expect(command).toContain(`--ids ${stopped.receipt.ids?.entryId}`);
        expect(argvOf(command)).toEqual(expect.arrayContaining(["--profile", "work", "--workspace", mine.workspaceId]));
        const looked = await run(argvOf(command));
        expect(looked.code).toBe(0);
        expect(other.requests).toEqual([]);
    });
});

describe("a follow-up bound to its record", () => {
    it("does not stop a timer started after the one it was printed for", async () => {
        const first = await run(["clk115", "--json", "--profile", "work", "start", "First"]);
        const command = first.receipt.next?.[0]?.command ?? "";
        await run(["clk115", "--json", "--profile", "work", "stop"]);
        const second = await run(["clk115", "--json", "--profile", "work", "start", "Second"]);

        const stale = await run(argvOf(command));

        expect(stale.code).not.toBe(0);
        const entry = (mine.state.entries as Array<{ id: string; timeInterval: { end: string | null } }>).find((item) => item.id === second.receipt.ids?.entryId);
        expect(entry?.timeInterval.end ?? null).toBeNull();
    });

    it("verifies a created task by its ID", async () => {
        const created = await run(["clk115", "--json", "--profile", "work", "tasks", "create", "cccccccccccccccccccccccc", "Review"]);
        expect(created.code).toBe(0);
        expect(created.receipt.next?.[0]?.command).toContain(`tasks get cccccccccccccccccccccccc ${created.receipt.ids?.taskId}`);
    });
});

describe("the host a follow-up addresses", () => {
    it("is named even when it is the default", () => {
        expect(followUpSelectors({ apiKey: "k", workspaceId: "w" })).toEqual(["--workspace", "w", "--region", "global"]);
    });

    it("is refused, not replaced, when an ambient setting names another one", async () => {
        // The pinned host and a base URL exported later conflict; the CLI stops before any request rather than pick one.
        const config = loadConfig({ region: "global" }, { CLOCKIFY_API_KEY: "k", CLOCKIFY_BASE_URL: "http://127.0.0.1:1/api/v1", CLOCKIFY_HOME: home });
        await expect(buildRoutingOptions(config.region, config.subdomain, config.baseUrl)).rejects.toThrow(/provide only one of them/);
    });
});
