#!/usr/bin/env node
// One command for drift detection.
//
//   npm run drift:live                      live, against a pinned sacrificial workspace
//   npm run drift:twin                      offline, against the twin
//   ... -- --plant '<claimId>=<json value>' alter one model expectation (proves detection)
//   ... -- --out <dir>                      also write drift-report.json and drift-report.md
//
// Live credentials come only from CLOCKIFY_DRIFT_API_KEY and CLOCKIFY_DRIFT_WORKSPACE_ID.
// Exit codes: 0 pass, 1 drift, 2 inconclusive, 3 refused.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { createClockifyEmulator } from "../../testkit/index.mjs";
import { coverage } from "./coverage.mjs";
import { loadModel, plantExpectation } from "./expect.mjs";
import { PLAN_PARTS } from "./plan-answers.mjs";
import { buildReport, EXIT, renderMarkdown } from "./report.mjs";
import { runSuite } from "./suite.mjs";
import { DRIFT_TARGETS, DriftRefusal, resolveLiveTarget } from "./targets.mjs";

export const TWIN_WORKSPACE_ID = "6b1dfdbdb943e372855a918b";

/**
 * Where the twin itself disagrees with the model. These are twin fidelity gaps
 * (capability 3), not API drift, so the offline run lists them without judging.
 * Live runs never use this list.
 */
export const TWIN_KNOWN_DIVERGENCES = Object.freeze({
    "getWorkspaceInfo.nullable.response.costRate":
        "the twin seeds a null workspace costRate (testkit/mock-clockify-server.mjs); the model infers non-null from one owner recording",
});

function redact(text, secrets) {
    let out = text;
    for (const secret of secrets) if (secret && secret.length >= 8) out = out.split(secret).join("[redacted]");
    return out;
}

/**
 * The part of the suite for a live run on a plan with a small quota (suite.mjs). The weekly run checks the model.
 * Runs that a person starts take turns by their GitHub run number, so successive runs, an hour apart, do every part.
 */
export function livePart(env) {
    const run = Number(env.GITHUB_RUN_NUMBER);
    return env.GITHUB_EVENT_NAME === "workflow_dispatch" && Number.isSafeInteger(run) ? run % PLAN_PARTS.length : 0;
}

/** Run once and return { report, markdown, exitCode }. Never throws for a refusal. */
export async function drift({ mode, env = process.env, plant = [], twinOptions = {}, suiteOptions = {} }) {
    const startedAt = new Date().toISOString();
    const model = loadModel();
    const planted = [];
    for (const spec of plant) {
        const at = spec.indexOf("=");
        if (at < 1) throw new TypeError(`--plant expects <claimId>=<json>, got ${spec}`);
        const id = spec.slice(0, at);
        let value;
        try {
            value = JSON.parse(spec.slice(at + 1));
        } catch {
            throw new TypeError(`--plant expects <claimId>=<json>, got ${spec}`);
        }
        plantExpectation(model, id, value);
        planted.push(id);
    }
    let secrets = [];
    let report;
    try {
        if (mode === "live") {
            const resolved = resolveLiveTarget(env);
            if (resolved.inconclusive) {
                report = buildReport({ mode, planted, inconclusive: resolved.inconclusive, startedAt, finishedAt: new Date().toISOString() });
            } else {
                secrets = [resolved.apiKey, resolved.workspaceId];
                const run = await runSuite({ fetch: globalThis.fetch, ...resolved, model, part: livePart(env), ...suiteOptions });
                report = buildReport({ mode, target: resolved.target, run, planted, startedAt, finishedAt: new Date().toISOString(), coverage: coverage(model, run) });
            }
        } else if (mode === "twin") {
            const twin = createClockifyEmulator({ role: "owner", workspaceId: TWIN_WORKSPACE_ID, rateLimit: false, ...twinOptions });
            const target = DRIFT_TARGETS[TWIN_WORKSPACE_ID];
            // The twin has no recorded control for creating a billable project, so it takes the default.
            const run = await runSuite({
                fetch: twin.fetch, apiKey: "twin", workspaceId: TWIN_WORKSPACE_ID, target, model,
                minIntervalMs: 0, retryDelayMs: 5, excluded: TWIN_KNOWN_DIVERGENCES, projectBody: { isPublic: true }, ...suiteOptions,
            });
            report = buildReport({ mode, target: { ...target, name: "twin (production stand-in)" }, run, planted, startedAt,
                finishedAt: new Date().toISOString(), coverage: coverage(model, run) });
        } else {
            throw new TypeError("drift: pass --live or --twin");
        }
    } catch (error) {
        if (!(error instanceof DriftRefusal)) throw error;
        const markdown = `# Clockify drift report: REFUSED\n\n- ${error.message}\n`;
        return { report: { verdict: "refused", reason: error.code, planted }, markdown, exitCode: EXIT.refused };
    }
    const markdown = redact(renderMarkdown(report), secrets);
    report = JSON.parse(redact(JSON.stringify(report), secrets));
    return { report, markdown, exitCode: EXIT[report.verdict] };
}

async function main() {
    const { values } = parseArgs({
        options: {
            live: { type: "boolean" },
            twin: { type: "boolean" },
            plant: { type: "string", multiple: true },
            out: { type: "string" },
            json: { type: "boolean" },
        },
    });
    if (values.live === values.twin) {
        console.error("drift: pass exactly one of --live or --twin");
        process.exit(EXIT.refused);
    }
    let result;
    try {
        result = await drift({ mode: values.live ? "live" : "twin", plant: values.plant ?? [] });
    } catch (error) {
        // A plant the suite cannot check is a usage error: say why and stop before any request.
        if (!(error instanceof TypeError) || !/plant/.test(error.message)) throw error;
        console.error(error.message);
        process.exit(EXIT.refused);
    }
    const { report, markdown, exitCode } = result;
    if (values.out) {
        fs.mkdirSync(values.out, { recursive: true });
        fs.writeFileSync(path.join(values.out, "drift-report.json"), `${JSON.stringify(report, null, 2)}\n`);
        fs.writeFileSync(path.join(values.out, "drift-report.md"), markdown);
    }
    process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : markdown);
    process.exitCode = exitCode;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
