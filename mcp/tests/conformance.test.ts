import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error -- untyped .mjs harness shared with the CLI entrypoint
import { expectedFailures, requiredScenarios, REVISIONS, runConformance, summarize } from "../scripts/run-conformance.mjs";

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

/** The suite calls tools, prompts and resources that only its own reference server has. */
const FIXTURE_NOT_SHIPPED =
    /(?:Tool|Prompt) test_\w+ not found|Resource not found: test:\/\/|does not list the diagnostic tool 'test_\w+'/u;
/** The same missing tools: these checks report only that no InputRequiredResult came. */
const NO_INPUT_REQUEST = /InputRequiredResult/u;
const METHOD_NOT_FOUND = /Method not found/u;
const STATELESS_SSE = /session ID/u;
/** The server declares no listChanged and refuses the stream, but not with the -32601 that the suite accepts. */
const LISTEN_REFUSED = /notifications\/subscriptions\/acknowledged|no notification frames/u;

const because = (reason: RegExp, names: string[]): Record<string, RegExp> =>
    Object.fromEntries(names.map((name) => [name, reason]));

const FIXTURE_SCENARIOS = [
    "tools-call-simple-text",
    "tools-call-image",
    "tools-call-audio",
    "tools-call-embedded-resource",
    "tools-call-mixed-content",
    "tools-call-error",
    "tools-call-with-progress",
    "prompts-get-simple",
    "prompts-get-with-args",
    "prompts-get-embedded-resource",
    "prompts-get-with-image",
    "resources-read-text",
    "resources-read-binary",
    "resources-templates-read",
];

/** What must pass with a real check, and what may fail, each with the only message that excuses it. */
const EXPECTATIONS: Record<string, { applicable: string[]; excused: Record<string, RegExp> }> = {
    "2026-07-28": {
        applicable: [
            "caching",
            "dns-rebinding-protection",
            "http-header-validation",
            "input-required-result-unsupported-methods",
            "input-required-result-validate-input",
            "prompts-list",
            "resources-list",
            "sep-2164-resource-not-found",
            "server-sse-multiple-streams",
            "tools-list",
        ],
        excused: {
            ...because(FIXTURE_NOT_SHIPPED, [
                ...FIXTURE_SCENARIOS,
                "input-required-result-basic-elicitation",
                "input-required-result-basic-sampling",
                "input-required-result-basic-list-roots",
                "input-required-result-capability-check",
                "input-required-result-ignore-extra-params",
                "input-required-result-multiple-input-requests",
                "input-required-result-non-tool-request",
                "input-required-result-request-state",
                "input-required-result-result-type",
                "server-stateless:sep-2575-server-rejects-undeclared-capability",
                "server-stateless:sep-2575-missing-capability-http-400",
                "server-stateless:sep-2575-http-server-no-independent-requests-on-stream",
                "server-stateless:sep-2575-server-no-log-without-loglevel",
            ]),
            ...because(NO_INPUT_REQUEST, [
                "input-required-result-missing-input-response",
                "input-required-result-multi-round",
                "input-required-result-tampered-state",
            ]),
            "completion-complete": METHOD_NOT_FOUND,
            ...because(LISTEN_REFUSED, [
                "server-stateless:sep-2575-server-sends-subscription-ack",
                "server-stateless:sep-2575-server-tags-subscription-id",
            ]),
        },
    },
    "2025-11-25": {
        applicable: [
            "dns-rebinding-protection",
            "ping",
            "prompts-list",
            "resources-list",
            "server-initialize",
            "tools-list",
        ],
        excused: {
            ...because(FIXTURE_NOT_SHIPPED, [
                ...FIXTURE_SCENARIOS,
                "tools-call-sampling",
                "tools-call-elicitation",
                "elicitation-sep1034-defaults",
                "elicitation-sep1330-enums",
            ]),
            ...because(METHOD_NOT_FOUND, [
                "completion-complete",
                "logging-set-level",
                "tools-call-with-logging",
                "resources-subscribe",
                "resources-unsubscribe",
            ]),
            "server-sse-multiple-streams": STATELESS_SSE,
        },
    },
};

// The caching scenario reads the page of the reports app, which only a build makes. CI tests before it builds.
beforeAll(() => {
    const mcpDirectory = fileURLToPath(new URL("..", import.meta.url));
    if (existsSync(new URL("../dist/apps/reports-dashboard.html", import.meta.url))) return;
    execFileSync(process.execPath, ["scripts/build-reports-app.mjs"], { cwd: mcpDirectory, stdio: "pipe" });
}, 60_000);

const scenarioOf = (entry: string): string => entry.split(":")[0] ?? entry;

it("checks both revisions that the server speaks", () => {
    expect(Object.keys(EXPECTATIONS)).toEqual(REVISIONS);
});

describe.each(Object.entries(EXPECTATIONS))("official MCP conformance on %s (remote HTTP)", (revision, expected) => {
    let run: ConformanceRun;
    let summary: Map<string, ScenarioSummary>;

    beforeAll(async () => {
        run = (await runConformance({ revision })) as ConformanceRun;
        summary = new Map(
            (summarize(run.scenarios) as ScenarioSummary[]).map((row) => [row.scenario, row]),
        );
    }, 240_000);

    it("exits cleanly against the expected-failures baseline", () => {
        expect(run.exitCode, run.output).toBe(0);
    });

    it("judges every scenario that the revision requires of a server", () => {
        const judged = new Set([...expected.applicable, ...Object.keys(expected.excused).map(scenarioOf)]);
        expect([...judged].filter((scenario) => !summary.has(scenario))).toEqual([]);
        expect((requiredScenarios(revision) as string[]).filter((scenario) => !judged.has(scenario))).toEqual([]);
    });

    it.each(expected.applicable)("passes %s with real checks and no warnings", (scenario) => {
        const row = summary.get(scenario);
        expect(row?.passed, scenario).toBeGreaterThan(0);
        expect(row?.failures, scenario).toEqual([]);
        expect(row?.warnings, scenario).toEqual([]);
    });

    it("keeps the baseline file and the documented reasons in step", () => {
        expect((expectedFailures(revision) as string[]).sort()).toEqual(Object.keys(expected.excused).sort());
    });

    it.each(Object.entries(expected.excused))("fails %s only for its documented reason", (entry, reason) => {
        const [scenario = entry, checkId] = entry.split(":");
        const row = summary.get(scenario);
        const problems = [...(row?.failures ?? []), ...(row?.warnings ?? [])].filter(
            (problem) => checkId === undefined || problem.id === checkId,
        );
        expect(problems.length, entry).toBeGreaterThan(0);
        for (const problem of problems) {
            expect(problem.message, `${scenario}: ${problem.id}`).toMatch(reason);
        }
        if (reason === STATELESS_SSE) {
            expect(row?.failures, scenario).toEqual([]);
        }
    });
});
