import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { CORPUS } from "./corpus.js";
import { buildReceipt, classify, DEFECTS, type DefectId, type Intent, runIntent, type RunResult, SERVER_ENTRY, type Surface, type SurfaceListing, TRANSPORT, verdict } from "./runner.js";

// Each intent of the corpus runs as a scripted client against the role-aware mock and must end in the outcome class
// its contract names. An intent that reproduces a known defect stays marked until the defect is fixed; then the marker
// must go, because a marked intent that passes fails here. AGENT_QUALIFICATION_RECEIPT=<path> writes the receipt.

describe("the qualification verdict", () => {
    it("passes a run without failures and fails one with a failure no defect owns", () => {
        expect(verdict([], []).status).toBe("pass");
        expect(verdict([{ text: "outcome partial, expected completed" }], []).status).toBe("fail");
    });

    it("keeps a known defect while it reproduces, and fails its marker once it no longer does", () => {
        expect(verdict([{ text: "check failed", defect: "D3" }], ["D3"]).status).toBe("known_defect");
        expect(verdict([], ["D3"])).toEqual({ status: "fail", failures: ["knownDefect D3 no longer reproduces: remove the marker"] });
        expect(verdict([{ text: "check failed", defect: "D3" }], ["D3", "Q1"]).status).toBe("fail");
    });

    it("fails a new failure behind an old marker", () => {
        expect(verdict([{ text: "check failed", defect: "D3" }, { text: "unintended write: POST /x" }], ["D3"]).status).toBe("fail");
        expect(verdict([{ text: "check failed", defect: "D6" }], ["D3"]).status).toBe("fail");
    });

    it("classifies an envelope by what a client can read in it", () => {
        expect(classify({ ok: true })).toBe("completed");
        expect(classify({ ok: true, clarification: { question: "Which one?" } })).toBe("missing_info");
        expect(classify({ ok: true, warnings: [{ code: "amounts_hidden" }] })).toBe("alternative");
        expect(classify({ ok: false, error: { code: "role_access_restricted", message: "" } })).toBe("permission_or_config");
        expect(classify({ ok: false, error: { code: "invalid_request", message: "" }, changed: { updated: [{ type: "time_entry", id: "1" }] } })).toBe("partial");
        expect(classify({ ok: false, error: { code: "clockify_upstream_error", message: "" }, recovery: { hint: "The write may already have been applied." } })).toBe("uncertain");
        expect(classify({ ok: false, error: { code: "conflict", message: "" } })).toBe("unclassified");
    });
});

describe("the corpus", () => {
    it("has unique ids and declares only defects the runner knows", () => {
        expect(new Set(CORPUS.map((intent) => intent.id)).size).toBe(CORPUS.length);
        const declared = CORPUS.flatMap((intent) => (intent.knownDefects ?? []).map((entry) => entry.id));
        for (const id of declared) expect(Object.keys(DEFECTS)).toContain(id);
        for (const id of Object.keys(DEFECTS) as DefectId[]) expect(declared, `no intent reproduces ${id}`).toContain(id);
    });

    it("verifies every intent with a check, so that no outcome is graded on the envelope alone", () => {
        expect(CORPUS.filter((intent) => (intent.checks ?? []).length === 0).map((intent) => intent.id)).toEqual([]);
    });
});

describe("the runner", () => {
    it("fails a completed write intent when none of its writes reached Clockify", async () => {
        const intent: Intent = {
            id: "Z1",
            intent: "Submit my timesheet, scripted with a read only",
            role: "member",
            profile: "a",
            surfaces: ["lean"],
            plan: [{ call: "clockify_status" }],
            expected: "completed",
            writes: [/^POST \/workspaces\/\w+\/approval-requests$/],
            checks: [{ name: "a check that holds", holds: () => true }],
        };
        const result = await runIntent(intent, "lean", new Map());
        expect(result.status).toBe("fail");
        expect(result.failures).toContain("no write the intent allows was applied");
    });

    // A review intent must not change its verdict with the instant it runs: at Monday 00:05 UTC "a few hours ago" is last week.
    it.skipIf(TRANSPORT === "stdio").each(["N4", "N12"])("gives %s the same verdict at Monday 00:05 UTC", async (id) => {
        const NativeDate = Date;
        const next = new NativeDate();
        next.setUTCDate(next.getUTCDate() + ((8 - next.getUTCDay()) % 7 || 7));
        const offset = NativeDate.UTC(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate(), 0, 5) - NativeDate.now();
        class Shifted extends NativeDate {
            constructor(...args: unknown[]) {
                super(...((args.length > 0 ? args : [NativeDate.now() + offset]) as [number]));
            }
            static override now() {
                return NativeDate.now() + offset;
            }
        }
        globalThis.Date = Shifted as DateConstructor;
        try {
            const result = await runIntent(CORPUS.find((intent) => intent.id === id)!, "lean", new Map());
            expect(result.status, result.failures.join("\n")).not.toBe("fail");
        } finally {
            globalThis.Date = NativeDate;
        }
    });
});

const listings = new Map<Surface, SurfaceListing>();
const results: RunResult[] = [];

describe("agent qualification against the role-aware mock", () => {
    for (const intent of CORPUS)
        for (const surface of intent.surfaces)
            it(`${intent.id} ${surface}: ${intent.intent}`, async () => {
                const result = await runIntent(intent, surface, listings);
                results.push(result);
                expect(result.status, result.failures.join("\n")).not.toBe("fail");
            });
});

afterAll(() => {
    const target = process.env.AGENT_QUALIFICATION_RECEIPT;
    if (!target || results.length === 0) return;
    const git = (...args: string[]) => execFileSync("git", args, { cwd: import.meta.dirname, encoding: "utf8" }).trim();
    const receipt = buildReceipt(results, listings, {
        transport: TRANSPORT,
        entry: SERVER_ENTRY,
        head: git("rev-parse", "--short=8", "HEAD"),
        sourceCommit: git("log", "-1", "--format=%h", "--abbrev=8", "--", "../../src", "../../../wrapper"),
    });
    mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
    writeFileSync(path.resolve(target), `${JSON.stringify(receipt, null, 2)}\n`);
});
