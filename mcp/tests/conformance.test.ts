/**
 * Official @modelcontextprotocol/conformance server suite, run offline against
 * the authenticated remote HTTP pipeline by scripts/run-conformance.mjs.
 *
 * The CLI already fails on an unlisted failure or a stale baseline entry. This
 * test also pins the reason each baselined scenario fails, so a protocol error
 * cannot hide behind a "fixture not shipped" entry, and requires every
 * applicable scenario to pass with at least one real check.
 */
import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error -- untyped .mjs harness shared with the CLI entrypoint
import { BASELINE_PATH, runConformance, summarize } from "../scripts/run-conformance.mjs";

interface Check {
    id: string;
    status: "SUCCESS" | "FAILURE" | "WARNING" | "INFO" | "SKIPPED";
    message?: string;
}

interface ScenarioSummary {
    scenario: string;
    passed: number;
    warnings: Check[];
    failures: Check[];
}

interface ConformanceRun {
    exitCode: number;
    output: string;
    scenarios: Record<string, Check[]>;
}

/** Scenarios this server must pass outright. */
const APPLICABLE = [
    "server-initialize",
    "ping",
    "tools-list",
    "prompts-list",
    "resources-list",
    "dns-rebinding-protection",
];

const FIXTURE_NOT_SHIPPED =
    /MCP error -32602: (?:Tool test_\w+ not found|Prompt test_\w+ not found|Resource not found: test:\/\/)|Tool 'json_schema_2020_12_tool' not found/u;
const METHOD_NOT_FOUND = /MCP error -32601: Method not found/u;
const STATELESS_SSE = /session ID|priming event|retry field/u;

/** The single reason each baselined scenario may fail for. */
const EXPECTED_REASON: Record<string, RegExp> = {
    "tools-call-simple-text": FIXTURE_NOT_SHIPPED,
    "tools-call-image": FIXTURE_NOT_SHIPPED,
    "tools-call-audio": FIXTURE_NOT_SHIPPED,
    "tools-call-embedded-resource": FIXTURE_NOT_SHIPPED,
    "tools-call-mixed-content": FIXTURE_NOT_SHIPPED,
    "tools-call-error": FIXTURE_NOT_SHIPPED,
    "tools-call-with-progress": FIXTURE_NOT_SHIPPED,
    "tools-call-sampling": FIXTURE_NOT_SHIPPED,
    "tools-call-elicitation": FIXTURE_NOT_SHIPPED,
    "elicitation-sep1034-defaults": FIXTURE_NOT_SHIPPED,
    "elicitation-sep1330-enums": FIXTURE_NOT_SHIPPED,
    "json-schema-2020-12": FIXTURE_NOT_SHIPPED,
    "prompts-get-simple": FIXTURE_NOT_SHIPPED,
    "prompts-get-with-args": FIXTURE_NOT_SHIPPED,
    "prompts-get-embedded-resource": FIXTURE_NOT_SHIPPED,
    "prompts-get-with-image": FIXTURE_NOT_SHIPPED,
    "resources-read-text": FIXTURE_NOT_SHIPPED,
    "resources-read-binary": FIXTURE_NOT_SHIPPED,
    "resources-templates-read": FIXTURE_NOT_SHIPPED,
    "completion-complete": METHOD_NOT_FOUND,
    "logging-set-level": METHOD_NOT_FOUND,
    "tools-call-with-logging": METHOD_NOT_FOUND,
    "resources-subscribe": METHOD_NOT_FOUND,
    "resources-unsubscribe": METHOD_NOT_FOUND,
    "server-sse-polling": STATELESS_SSE,
    "server-sse-multiple-streams": STATELESS_SSE,
};

function baselineEntries(): string[] {
    return readFileSync(BASELINE_PATH as string, "utf8")
        .split("\n")
        .map((line) => /^\s+-\s+([a-z0-9-]+)\s*$/u.exec(line)?.[1])
        .filter((entry): entry is string => entry !== undefined);
}

describe("official MCP conformance (remote HTTP)", () => {
    let run: ConformanceRun;
    let summary: Map<string, ScenarioSummary>;

    beforeAll(async () => {
        run = (await runConformance()) as ConformanceRun;
        summary = new Map(
            (summarize(run.scenarios) as ScenarioSummary[]).map((row) => [row.scenario, row]),
        );
    }, 240_000);

    it("exits cleanly against the expected-failures baseline", () => {
        expect(run.exitCode, run.output).toBe(0);
    });

    it("runs every server scenario the suite defines", () => {
        expect([...summary.keys()].sort()).toEqual(
            [...APPLICABLE, ...Object.keys(EXPECTED_REASON)].sort(),
        );
    });

    it.each(APPLICABLE)("passes %s with real checks and no warnings", (scenario) => {
        const row = summary.get(scenario);
        expect(row?.passed, scenario).toBeGreaterThan(0);
        expect(row?.failures, scenario).toEqual([]);
        expect(row?.warnings, scenario).toEqual([]);
    });

    it("keeps the baseline file and the documented reasons in step", () => {
        expect(baselineEntries().sort()).toEqual(Object.keys(EXPECTED_REASON).sort());
    });

    it.each(Object.entries(EXPECTED_REASON))(
        "fails %s only for its documented reason",
        (scenario, reason) => {
            const row = summary.get(scenario);
            const problems = [...(row?.failures ?? []), ...(row?.warnings ?? [])];
            expect(problems.length, scenario).toBeGreaterThan(0);
            for (const problem of problems) {
                expect(problem.message, `${scenario}: ${problem.id}`).toMatch(reason);
            }
            if (reason === STATELESS_SSE) {
                expect(row?.failures, scenario).toEqual([]);
            }
        },
    );
});
