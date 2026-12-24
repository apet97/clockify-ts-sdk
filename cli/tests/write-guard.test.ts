import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClient } from "../src/client.js";
import type { Services } from "../src/commands/types.js";
import { main } from "../src/index.js";

const workspaceId = "a".repeat(24);
const userId = "b".repeat(24);
let plan: string;
let roles: Array<{ role: string }>;
let writes: string[];
let reads: string[];
let err: string[];
let customFields: unknown[];

beforeEach(() => {
    plan = "FREE";
    roles = [];
    writes = [];
    reads = [];
    err = [];
    customFields = [];
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
    // A workspace on `plan` whose signed-in user holds `roles`; every write is recorded and answered.
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);
        if (request.method !== "GET") {
            writes.push(`${request.method} ${pathname}`);
            return Response.json({ id: "c".repeat(24), name: "made" });
        }
        reads.push(pathname);
        if (pathname.endsWith("/user")) return Response.json({ id: userId, email: "me@example.com" });
        if (pathname.endsWith(`/workspaces/${workspaceId}`)) {
            return Response.json({ id: workspaceId, featureSubscriptionType: plan, workspaceSettings: {} });
        }
        if (pathname.endsWith(`/workspaces/${workspaceId}/users`)) {
            return Response.json([{ id: userId, status: "ACTIVE", roles }]);
        }
        return Response.json(pathname.endsWith("/custom-fields") ? customFields : []);
    });
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** The CLI's own client, as `clk115` builds it: the commands below add no guard of their own. */
const services: Services = { loadConfig: () => ({ workspaceId, apiKey: "k" }), buildClient };

const invoice = JSON.stringify({ clientId: "c".repeat(24), currency: "USD", dueDate: "2026-12-31T00:00:00Z", issuedDate: "2026-12-01T00:00:00Z", number: "1" });
const INVOICES = `POST /api/v1/workspaces/${workspaceId}/invoices`;
const filter = JSON.stringify({ dateRangeStart: "2026-07-01T00:00:00Z", dateRangeEnd: "2026-09-30T23:59:59Z", exportType: "JSON_V1" });

const commands: ReadonlyArray<readonly [name: string, argv: string[], sent: string, requiredPlan: RegExp, member: "refused" | "sent"]> = [
    ["operations call", ["operations", "call", "invoices.create", "--body", invoice], INVOICES, /STANDARD/, "refused"],
    ["a raw api write", ["api", "POST", "/workspaces/{workspaceId}/invoices", "--body", invoice], INVOICES, /STANDARD/, "refused"],
    // Not guarded before the client carried the policy. Clockify took a shared report of a member
    // (cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json row 1612).
    ["shared-reports create", ["shared-reports", "create", "--name", "Q3", "--type", "SUMMARY", "--filter", filter], `POST /v1/workspaces/${workspaceId}/shared-reports`, /BASIC/, "sent"],
];

describe.each(commands)("CLI write guard on %s", (_name, argv, sent, requiredPlan, member) => {
    const run = () => main(["node", "clk115", "--json", ...argv], services);

    it("refuses a write the workspace plan lacks before sending it, naming the required plan", async () => {
        expect(await run()).toBe(1);
        expect(writes).toEqual([]);
        expect(err.join("\n")).toMatch(/feature_unavailable/);
        expect(err.join("\n")).toMatch(requiredPlan);
        // Nothing was sent, so the command can be repeated as it is.
        expect(err.join("\n")).toMatch(/"stage":\s*"before_dispatch"/);
    });

    it("refuses a member's write before sending it only when the measured role table denies it", async () => {
        plan = "PRO";
        expect(await run()).toBe(member === "refused" ? 1 : 0);
        expect(writes).toEqual(member === "refused" ? [] : [sent]);
        expect(err.join("\n").includes("role_access_restricted")).toBe(member === "refused");
    });

    it("sends the write when the plan and the role allow it", async () => {
        plan = "PRO";
        roles = [{ role: "WORKSPACE_ADMIN" }];
        expect(await run()).toBe(0);
        expect(writes).toEqual([sent]);
    });
});

it("starts a timer without a required custom field and prints the command that can set one", async () => {
    plan = "PRO";
    customFields = [{ id: "f".repeat(24), name: "Ticket", required: true, status: "VISIBLE", entityType: "TIMEENTRY" }];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((line) => err.push(String(line)) > 0);
    expect(await main(["node", "clk115", "--json", "start", "Work"], services)).toBe(0);
    stderr.mockRestore();
    expect(writes).toEqual([`POST /api/v1/workspaces/${workspaceId}/time-entries`]);
    expect(err.join("")).toMatch(/^warning: This workspace requires a value for custom field "Ticket" .* Set it with `clk115 .*operations call timeEntries\.update`\. Send the other fields of the timer too: .*\n$/);
});

it.each([
    ["a tag name", ["tags", "create", "x".repeat(101)], /Tag name cannot be longer than 100\./],
    ["a duration", ["log", "9999h", "Work"], /cannot have duration more than 999 hours/],
])("refuses %s that Clockify is known to refuse, and says that it was not sent", async (_what, argv, text) => {
    expect(await main(["node", "clk115", "--json", ...argv], services)).toBe(1);
    expect(writes).toEqual([]);
    expect(JSON.parse(err.join("")) as unknown).toMatchObject({ code: "invalid_request", error: expect.stringMatching(text) as unknown, stage: "before_dispatch", replaySafe: true, recovery: expect.stringMatching(/^This write was not sent/) as unknown });
});

describe("CLI write guard on batch", () => {
    it("reports a row the plan lacks as rejected, not as a write that may have applied, and sends nothing", async () => {
        const out: string[] = [];
        vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done: () => void) => {
            out.push(line);
            setImmediate(done);
            return true;
        }) as typeof process.stdout.write);
        const dir = mkdtempSync(path.join(tmpdir(), "clk115-guard-"));
        try {
            const source = path.join(dir, "rows.ndjson");
            writeFileSync(source, JSON.stringify({ operation: "invoices.create", body: JSON.parse(invoice) as unknown }));
            const code = await main(["node", "clk115", "batch", `@${source}`], services);
            expect(code).not.toBe(0);
            expect(writes).toEqual([]);
            expect(JSON.parse(out.join("")) as unknown).toMatchObject({ index: 0, outcome: "rejected", error: expect.stringMatching(/STANDARD/) as unknown });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
