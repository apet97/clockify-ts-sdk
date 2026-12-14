#!/usr/bin/env node
// Use both real SDKs on the same unweighted public queries. The before
// argument points at a separate, built SDK 0.11.0 checkout. No network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { tsImport } from "tsx/esm/api";

import { registeredCapabilities, roles } from "./generate-capabilities.mjs";
import { withCoverage } from "./lib/capability-coverage-docs.mjs";
import { questionKey, questions, uncovered } from "./lib/capability-panel.mjs";
import { checkHoldoutPart, isHoldoutSection } from "./live/capability-holdout.mjs";
import { settingValues } from "./lib/capability-settings.mjs";
import { differences, holdoutParts, referenceProfile, requiredHoldoutParts, settingsDistance } from "./live/capability-sweep.mjs";
import {
    actorSettings, confirmedManagerVisibility, isMeasurement, isValidationAttempt, measurementContext, retryContext, roleOnlyPrediction,
    validateSweep, validationViews,
} from "./live/capability-validation.mjs";
import { validateVariants } from "./live/capability-variants.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, root), "utf8"));
const reportFile = "spec/evidence/capability-coverage.json";
const historicalCommit = "33073a41b7123125456f1452f39ba6deb1790b12";
const lastOriginalRun = "2026-12-13T09:15:09.378Z";
const regions = ["global", "euc1", "use2", "euw2", "apse2", "developer"];
const tiers = ["TRIAL", "PRO", "ENTERPRISE"];

function minimumDistance(settings, profiles) {
    return Math.min(...profiles.map((profile) => settingsDistance(settings, profile.settings)));
}

// A later success must never hide an earlier, decisive contradiction.
// Re-score against the corrected SDK and require the new capture to
// exercise each still-predicted target under the same caller settings.
export function confirmRerun(prior, retry, lookup, panel) {
    const interrupted = prior.feature === "capabilities-validation-incomplete";
    if (!interrupted) assert.equal(prior.feature, "capabilities-validation-mismatch");
    assert.equal(retry.feature, "capabilities-validation");
    const score = validateSweep({ ...prior, feature: retry.feature }, true, lookup, panel);
    assert.deepEqual(score.mismatches.filter(item => item.actual !== "unknown" ||
        (!interrupted && item.action === "auditLogReport.search")), [],
        "earlier held-out response still contradicts the SDK");
    const earlier = validationViews(prior, panel), later = validationViews(retry, panel);
    if (earlier.all) assert.ok(later.all, "retry missing manager visibility confirmation");
    if (interrupted) {
        // A failed workspace read has no view to compare. Every successful
        // read, including one that agreed with the owner, must be repeated.
        for (const [role, settings] of earlier.reads) {
            assert.deepEqual(later.reads.get(role), settings, "retry changed role settings");
        }
    } else assert.deepEqual(later.reads, earlier.reads, "retry changed role settings");
    function targets(run, views) {
        const checked = new Set();
        for (const [index, row] of run.rows.entries()) {
            if (!(run === prior ? isValidationAttempt(row) : isMeasurement(row))) continue;
            const { action, context, receipt } = run === prior
                ? retryContext(run, row, index) : measurementContext(run, row, index);
            for (const { context: candidate } of views.candidates(action, context)) {
                const expected = lookup(action, candidate).status;
                const bare = roleOnlyPrediction(action, candidate, lookup);
                if (expected === "unknown" && !bare) continue;
                if (receipt) {
                    assert.ok((expected === "unknown" || expected === receipt) && (!bare || bare.status === receipt),
                        "earlier held-out response still contradicts the SDK at row " + index + " " + action);
                }
                checked.add(questionKey(action, candidate.role, candidate.entity));
            }
        }
        return checked;
    }
    const fresh = targets(retry, later);
    for (const target of targets(prior, earlier)) {
        assert.ok(fresh.has(target), "retry dropped a predicted target " + target);
    }
}

export function groups(runs, load = read) {
    const cohorts = new Map(), times = new Map();
    for (const { cassette, feature, recordedAt } of runs) {
        if (!["capabilities-validation", "capabilities-validation-mismatch", "capabilities-validation-incomplete"].includes(feature)) continue;
        const file = cassette.split("/").at(-1);
        if (!/^capabilities-validation-[a-z]+-holdout-/.test(file)) continue;
        const match = /^capabilities-validation-(sweep|audit)-holdout-([a-z0-9]+)(?:-([a-z0-9-]+))?-(\d{17})\.json$/.exec(file);
        assert.ok(match && isHoldoutSection(match[1], match[3]), "unknown held-out section " + file);
        const [, kind, name, section, stamp] = match;
        const time = Date.parse(recordedAt);
        assert.ok(Number.isFinite(time) && new Date(time).toISOString().replace(/\D/g, "") === stamp,
            "wrong held-out timestamp " + file);
        if (feature.endsWith("-incomplete") && !load(cassette).rows.some(isValidationAttempt)) continue;
        times.set(cassette, time);
        if (!cohorts.has(name)) cohorts.set(name, { primary: [], audits: [], supplements: [], disagreements: [], interrupted: [] });
        const group = cohorts.get(name);
        if (feature.endsWith("-incomplete")) group.interrupted.push(cassette);
        else if (feature.endsWith("-mismatch")) group.disagreements.push(cassette);
        else if (kind === "audit") group.audits.push(cassette);
        else if (!section) group.primary.push(cassette);
        else group.supplements.push(cassette);
    }
    for (const { primary, audits, supplements } of cohorts.values()) {
        if (primary.length !== 1) continue; // validateProfiles requires exactly one.
        // A failed attempt can precede a full revalidation. Preserve it for
        // confirmRerun, but never use an earlier receipt as a confirmation.
        for (const file of [...audits, ...supplements]) {
            assert.ok(times.get(file) > times.get(primary[0]), "stale held-out supplement " + file);
        }
    }
    return [...cohorts].sort(([a], [b]) => a.localeCompare(b));
}

// Require one completed receipt for every part of the original sweep.
// Interrupted attempts never enter this list, even if their last probe succeeded.
export function completedHoldoutParts(label, supplements, settings, diagnostic = false) {
    const remaining = new Set(requiredHoldoutParts(settings)), files = new Set();
    const prefix = "capabilities-validation-sweep-holdout-" + label + "-";
    for (const file of supplements) {
        const name = file.split("/").at(-1);
        assert.ok(name.startsWith(prefix), "wrong held-out profile");
        const part = name.slice(prefix.length).replace(/-\d{17}\.json$/, "");
        if (!holdoutParts.includes(part)) continue;
        assert.ok(remaining.delete(part), "unexpected or duplicate held-out part " + part);
        files.add(file);
    }
    if (!diagnostic) assert.deepEqual([...remaining], [], "missing held-out parts");
    else if (remaining.size) console.info("Pending held-out parts", label, [...remaining]);
    return files;
}

export function validateProfiles(data, panel, lookup, { diagnostic = false } = {}) {
    const ledger = read("spec/evidence/live-probe-ledger.json").elevation.runs;
    const results = [], profiles = [];
    const reference = settingValues(read(referenceProfile).rows[0].response.workspaceSettings);
    for (const [label, { primary, audits, supplements, disagreements, interrupted }] of groups(ledger)) {
        assert.equal(primary.length, 1, "expected one completed primary run per held-out profile");
        const main = read(primary[0]);
        const profile = { plan: "TRIAL", region: "global", tokenType: "apiKey", settings: main.settings[main.rows[0].settings] };
        const distance = minimumDistance(profile.settings, data.profiles);
        assert.ok(distance >= 3, "held-out settings too close to a recorded profile");
        assert.ok(minimumDistance(profile.settings, profiles) >= 1, "duplicate held-out profile");
        profiles.push(profile);
        validateVariants(main);
        const measured = new Set(), auditRoles = new Set(), pairs = new Set(), actions = new Set();
        const observedRoles = new Set(), documented = new Set(), inferred = new Set();
        const verified = new Map(roles.map((role) => [role, new Set()]));
        const actorProfiles = actorSettings(main);
        const split = completedHoldoutParts(label, supplements, profile.settings, diagnostic);
        const managersSeeAll = confirmedManagerVisibility(main);
        const minimumActorDistance = Math.min(distance, ...[...actorProfiles.values()].map(settings =>
            minimumDistance(settings, data.profiles)));
        assert.ok(minimumActorDistance >= 3, "held-out caller settings too close to a recorded profile");
        const actorMeasured = new Map([...actorProfiles.keys()].map((role) => [role, new Set()]));
        const actual = settingValues(profile.settings);
        const changes = Object.fromEntries(differences(actual, reference).map(key => [key, actual[key]]));
        const result = { label, changes, distance, minimumActorDistance, primary: primary[0], supplements, audits, disagreements, interrupted, requests: 0,
            probes: 0, predicted: 0, supported: 0, restricted: 0, actorChecks: 0, errors: 0, priorRequests: 0 };
        // Do not lose a failed comparison in the interrupted-setup count.
        // Require fresh measurements on the same profile and section.
        for (const file of [...disagreements, ...interrupted]) {
            assert.ok(!data.sources.includes(file) && !data.settings.sources.includes(file), "validation leakage");
            const retry = [...primary, ...supplements, ...audits].find((candidate) =>
                candidate > file && candidate.replace(/-\d+\.json$/, "") === file.replace(/-\d+\.json$/, ""));
            assert.ok(retry, "held-out measurement requires a new run of " + file);
            const prior = read(file);
            result.priorRequests += prior.rows.length;
            assert.deepEqual(differences(prior.settings[prior.rows[0].settings], profile.settings), []);
            confirmRerun(prior, read(retry), lookup, panel);
        }
        for (const file of [...primary, ...supplements, ...audits]) {
            const run = file === primary[0] ? main : read(file);
            const views = validationViews(run, panel);
            const { actors } = views;
            if (split.has(file)) checkHoldoutPart(run, profile.settings, actorProfiles, managersSeeAll);
            else assert.ok(!views.all || run === main, "manager visibility confirmation outside primary");
            for (const settings of actors.values()) {
                const nearest = minimumDistance(settings, data.profiles);
                assert.ok(nearest >= 3, "supplement caller settings too close to a recorded profile");
                result.minimumActorDistance = Math.min(result.minimumActorDistance, nearest);
            }
            assert.ok(!data.sources.includes(file) && !data.settings.sources.includes(file), "validation leakage");
            const validation = validateSweep(run, true, lookup, panel);
            if (audits.includes(file)) {
                assert.deepEqual(run.rows.map((r) => r.case), ["workspace", "audit-credential-control", "probe"],
                    "incomplete audit run " + file);
                assert.equal(run.rows[0].role, "owner");
                assert.equal(run.rows[0].status, 200);
                assert.equal(run.rows[2].operationId, "searchAuditLogs");
                assert.equal(validation.restricted, 1, "missing confirmed audit exclusion");
            }
            for (const field of ["probes", "predicted", "supported", "restricted", "actorChecks"]) result[field] += validation[field];
            const failed = new Set(validation.mismatches.map(({ index }) => index)).size;
            assert.equal(validation.predicted, validation.supported + validation.restricted + failed,
                "predicted requests must each have a single outcome");
            result.errors += failed;
            if (diagnostic && validation.mismatches.length) console.info(label, validation.mismatches);
            result.requests += run.rows.length;
            for (const [index, row] of run.rows.entries()) {
                if (!isMeasurement(row)) continue;
                const { action, context } = measurementContext(run, row, index);
                assert.equal(context.plan, profile.plan);
                assert.equal(context.region, profile.region);
                assert.equal(context.tokenType, profile.tokenType);
                assert.deepEqual(differences(context.settings, profile.settings), [], "different measurement settings");
                const { role } = context;
                const expected = actorProfiles.get(role);
                for (const { actor, context: candidate } of views.candidates(action, context)) {
                    const key = questionKey(action, role, candidate.entity);
                    const alternate = roleOnlyPrediction(action, candidate, lookup);
                    if (actor) {
                        if (expected && !differences(candidate.settings, expected).length) {
                            actorMeasured.get(role).add(key);
                            if (alternate) actorMeasured.get(role).add(questionKey(action, role, alternate.entity));
                        }
                        continue;
                    }
                    measured.add(key);
                    if (alternate) {
                        const bare = questionKey(action, role, alternate.entity);
                        assert.ok(panel.has(bare));
                        measured.add(bare);
                        verified.get(role).add(bare);
                        inferred.add(bare);
                    }
                    const prediction = lookup(action, candidate);
                    if (prediction.status !== "unknown") {
                        assert.ok(panel.has(key), "prediction outside the common question panel");
                        verified.get(role).add(key);
                        if (prediction.evidence === "documented") documented.add(key);
                        else if (prediction.evidence === "inferred") inferred.add(key);
                        else if (prediction.evidence === "observed") observedRoles.add(role);
                    }
                }
                pairs.add(action + "/" + role);
                actions.add(action);
                if (action === "auditLogReport.search") auditRoles.add(role);
            }
        }
        const gaps = uncovered(panel, profile, measured, lookup);
        const actorGaps = [];
        result.callerOnlyByRole = {};
        for (const [role, settings] of actorProfiles) {
            const queries = new Map([...panel].filter(([, q]) => q.role === role));
            const caller = { ...profile, settings };
            const seen = actorMeasured.get(role);
            actorGaps.push(...uncovered(queries, caller, seen, lookup));
            // Include only measured questions the owner's settings could not
            // answer. Use the primary caller view, not a temporary manager toggle.
            let extra = 0;
            for (const [key, { action, entity }] of queries) {
                if (!seen.has(key) || verified.get(role).has(key)) continue;
                if (lookup(action, { ...caller, role, entity }).status !== "unknown") extra++;
            }
            result.callerOnlyByRole[role] = extra;
        }
        result.callerOnly = Object.values(result.callerOnlyByRole).reduce((a, b) => a + b, 0);
        result.unverifiedActorPredictions = actorGaps.length;
        Object.assign(result, { actions: actions.size, pairs: pairs.size, distinct: measured.size, unverified: gaps.length });
        result.distinctPredictionsByRole = Object.fromEntries([...verified].map(([role, keys]) => [role, keys.size]));
        result.distinctPredictions = Object.values(result.distinctPredictionsByRole).reduce((a, b) => a + b, 0);
        result.distinctDocumented = documented.size;
        result.distinctInferred = inferred.size;
        if (diagnostic) {
            console.info(label, { ...result, supplements: supplements.length, audits: audits.length });
            if (gaps.length) console.info("Missing", gaps.map(({ action, role, entity }) => [action, role, entity]));
            if (actorGaps.length) console.info("Missing on actor settings", actorGaps.map(({ action, role, entity }) => [action, role, entity]));
        } else {
            assert.equal(audits.length, roles.length);
            assert.deepEqual([...auditRoles].sort(), [...roles].sort());
            for (const action of new Set(data.rows.map(([action]) => action))) {
                for (const role of roles) assert.ok(pairs.has(action + "/" + role), "missing " + action + "/" + role);
            }
            assert.equal(result.errors, 0, "held-out mismatch");
            for (const role of roles) assert.ok(observedRoles.has(role), "no observed predictions for " + role);
            assert.equal(result.predicted, result.supported + result.restricted);
            assert.equal(result.unverified, 0, "missing eligible live measurements");
            assert.equal(result.unverifiedActorPredictions, 0, "missing predictions under caller settings");
        }
        results.push(result);
    }
    if (!diagnostic) assert.ok(results.length >= 5, "five independent settings profiles required");
    return { results, profiles };
}

// Keep a separate regression cohort. The full cross-product below includes
// deliberately unmeasured entity/profile combinations; a rise there must
// never conceal the loss of an existing decision.
export function originalCases(data, lookup, { verifyAll = false } = {}) {
    const prior = new Set(read("spec/evidence/live-probe-ledger.json").elevation.runs
        .filter(({ recordedAt }) => recordedAt <= lastOriginalRun).map(({ cassette }) => cassette));
    const cases = new Map();
    for (const [action, role, profile, entity, status, source, index] of data.rows) {
        const file = data.sources[source];
        if (!verifyAll && !prior.has(file)) continue;
        const context = { ...data.profiles[profile], role, entity };
        const answer = lookup(action, context);
        assert.equal(answer.status, status, "changed outcome for " + action);
        assert.equal(answer.source, file + "#rows/" + index);
        if (verifyAll) {
            assert.equal(answer.evidence, "observed");
            assert.equal(answer.match.recordedCase, answer.source);
        }
        if (!prior.has(file)) continue;
        if (!cases.has(profile)) cases.set(profile, {
            settings: context.settings, recordedSettings: context.recordedSettings, panel: [],
        });
        cases.get(profile).panel.push({ action, role, entity });
    }
    assert.equal(cases.size, 25);
    assert.equal([...cases.values()].reduce((total, p) => total + p.panel.length, 0), 2520);
    return [...cases.values()];
}

function coverage(profiles, lookup) {
    const rows = [];
    for (const region of regions) {
        for (const plan of tiers) {
            let known = 0, documented = 0, inferred = 0;
            for (const { settings, recordedSettings, panel } of profiles) {
                for (const { action, role, entity } of panel) {
                    const answer = lookup(action, { settings, recordedSettings, plan, region, role, entity, tokenType: "apiKey" });
                    if (answer.status !== "unknown") known++;
                    if (answer.evidence === "documented") documented++;
                    if (answer.evidence === "inferred") inferred++;
                }
            }
            rows.push({ region, plan, known, documented, inferred });
        }
    }
    return rows;
}

// SDK 0.11 checked its original settings as a subset of the caller's DTO.
// A new profile can change a previously unrecorded field and still cover
// every old question at the original settings. Account for repeats when
// checking the saved before-counts without a second SDK installation.
function priorAnswers(original, set) {
    let count = 0;
    for (const { settings } of set) {
        const same = original.filter((item) => {
            const recorded = item.settings;
            const subset = Object.fromEntries(Object.keys(recorded).map((key) => [key, settings[key]]));
            return !differences(recorded, subset).length;
        });
        if (same.length === 1) count += same[0].panel.length;
    }
    return count;
}

// Keep the denominator explicit. The other catalog actions cannot take
// part in a settings comparison until they have a current observation.
export function settingCoverage({ actions, rows, settings }) {
    const observed = new Set(rows.map(([action]) => action));
    const measured = [...observed].map((name) => settings.actions[name]);
    const counts = { relevant: 0, irrelevant: 0, untested: 0 };
    const paths = {};
    for (const key of settings.settings) {
        const row = {
            relevant: measured.filter((a) => Object.hasOwn(a.relevant, key)).length,
            irrelevant: measured.filter((a) => Object.hasOwn(a.irrelevant, key)).length,
            untested: measured.filter((a) => a.untested.includes(key)).length,
        };
        assert.equal(row.relevant + row.irrelevant + row.untested, observed.size, "incomplete setting " + key);
        for (const name of Object.keys(counts)) counts[name] += row[name];
        paths[key] = row;
    }
    return { observedActions: observed.size, withoutCurrentEvidence: actions.filter((a) => !observed.has(a)),
        comparisons: observed.size * settings.settings.length, counts, paths };
}

export async function report({ before, diagnostic = false }) {
    const { canPerform } = await tsImport("../wrapper/capabilities.ts", import.meta.url);
    const data = registeredCapabilities();
    const panel = questions(data, roles);
    const { results, profiles } = validateProfiles(data, panel, canPerform, { diagnostic });
    if (diagnostic) return;
    const baseline = before ? await import(pathToFileURL(resolve(before)).href) : null;
    if (baseline) {
        const legacy = await import(new URL("./internal/capability-data.js", pathToFileURL(resolve(before))).href);
        assert.equal(legacy.CAPABILITY_PROFILES.length, 25, "expected the original 0.11.0 profiles");
        assert.equal(legacy.CAPABILITY_ROWS.length, 2520, "expected the original 0.11.0 cases");
        assert.deepEqual([...baseline.capabilityActions].sort(), [...data.actions].sort());
        originalCases(data, baseline.canPerform);
    }
    const stored = baseline ? null : read(reportFile);
    const report = {
        schemaVersion: 1, baseline: { version: "0.11.0", commit: historicalCommit },
        panel: { questions: panel.size, sha256: createHash("sha256").update(JSON.stringify([...panel.keys()].sort())).digest("hex") },
        settings: settingCoverage(data),
        referenceProfile, validation: results,
        coverage: {},
    };
    const queries = [...panel.values()];
    const cross = (p) => ({ settings: p.settings, recordedSettings: p.recordedSettings, panel: queries });
    // Every compiled observation must still resolve to its actual recording,
    // including caller views. Only the original cohort enters the first column.
    const original = originalCases(data, canPerform, { verifyAll: true });
    for (const [name, set] of [
        ["original", original], ["recorded", data.profiles.map(cross)], ["heldOut", profiles.map(cross)],
    ]) {
        const expectedPrior = name === "recorded" ? priorAnswers(original, set) : name === "original" ? 2520 : 0;
        const old = baseline ? coverage(set, baseline.canPerform) : stored.coverage[name].rows;
        const current = coverage(set, canPerform);
        report.coverage[name] = {
            profiles: set.length, total: set.reduce((count, p) => count + p.panel.length, 0),
            rows: current.map(({ region, plan, known, documented, inferred }, index) => {
                const prior = old[index];
                assert.equal(region, prior.region);
                assert.equal(plan, prior.plan);
                const count = baseline ? prior.known : prior.before;
                assert.equal(count, region === "global" && plan === "TRIAL" ? expectedPrior : 0,
                    "unexpected 0.11.0 coverage");
                assert.ok(known >= count, "lost coverage");
                assert.equal(known, current.find((r) => r.region === "global" && r.plan === plan).known,
                    "permission coverage changed with region");
                return { region, plan, before: count, after: known, documented, inferred };
            }),
        };
    }
    const live = report.coverage.heldOut.rows.find((row) => row.plan === "TRIAL" && row.region === "global");
    assert.equal(live.after, results.reduce((n, r) => n + r.distinctPredictions, 0), "unverified coverage");
    return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [mode, before, ...rest] = process.argv.slice(2);
    if (!["--check", "--write", "--gaps"].includes(mode) || rest.length || Boolean(before) !== (mode === "--write")) {
        throw new Error("Use --write PATH_TO_SDK_0.11_ESM_CAPABILITIES, --check or --gaps");
    }
    const result = await report({ before, diagnostic: mode === "--gaps" });
    if (result) {
        const guide = new URL("docs/capabilities.md", root);
        const current = readFileSync(guide, "utf8");
        const updated = withCoverage(current, result);
        if (mode === "--write") {
            writeFileSync(new URL(reportFile, root), JSON.stringify(result, null, 2) + "\n");
            writeFileSync(guide, updated);
        } else {
            assert.deepEqual(result, read(reportFile), "capability coverage is stale");
            assert.equal(updated, current, "docs/capabilities.md coverage is stale");
        }
        console.info(result.panel.questions, "questions across", result.validation.length, "held-out profiles verified.");
    }
}
