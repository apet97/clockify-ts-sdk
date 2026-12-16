#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { tsImport } from "tsx/esm/api";

import { canonicalRole, registeredCapabilities, roles } from "./generate-capabilities.mjs";
import { withCoverage } from "./lib/capability-coverage-docs.mjs";
import { DERIVED_RULES, DISABLED_MODULE, REFUSED_ROLE } from "./lib/capability-inference.mjs";
import { roleContext } from "./lib/capability-management.mjs";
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
const sumOf = (counts) => Object.values(counts).reduce((total, count) => total + count, 0);

/**
 * Count answers by their evidence. A derived refusal is an inference, so it
 * never adds to the observed count. The five kinds add up to the total.
 */
export function countEvidence(answers) {
    const counts = { observed: 0, derived: 0, documented: 0, inferred: 0, unknown: 0 };
    const derivedByRule = Object.fromEntries(DERIVED_RULES.map((rule) => [rule, 0]));
    let total = 0;
    for (const { status, evidence, rule, source, derivedFrom } of answers) {
        if (evidence === "derived") assert.equal(status, "restricted", "derived answers must be restricted");
        const kind = status === "unknown" ? "unknown" : evidence;
        assert.ok(Object.hasOwn(counts, kind), "unrecognized evidence " + kind);
        counts[kind]++;
        total++;
        if (kind !== "derived") continue;
        assert.ok(DERIVED_RULES.includes(rule), "unrecognized rule " + rule);
        assert.ok(Array.isArray(derivedFrom) && derivedFrom.length && derivedFrom[0] === source &&
            derivedFrom.every(ref => /^spec\/evidence\/cassettes\/elevation\/[a-z0-9._-]+\.json#rows\/\d+$/.test(ref)),
        "derived answer needs recorded anchors");
        derivedByRule[rule]++;
    }
    assert.equal(sumOf(derivedByRule), counts.derived);
    assert.equal(sumOf(counts), total, "answers must each have a single kind of evidence");
    return { ...counts, derivedRuleA: derivedByRule[DISABLED_MODULE], derivedRuleB: derivedByRule[REFUSED_ROLE], derivedByRule };
}

const hasNoLock = (settings) => settings.lockTimeEntries === null && settings.automaticLock === null;

/**
 * The panel asks every question on every profile, so some describe a situation
 * the workspace can't be in: an entry from a Kiosk that is off (or the other way
 * round), or a locked entry without a lock. A setting that is absent from the
 * response proves nothing, so its questions stay applicable.
 */
export function isInapplicable(entity, settings) {
    const kiosk = entity.kiosk !== undefined && typeof settings.kioskEnabled === "boolean" && entity.kiosk !== settings.kioskEnabled;
    return kiosk || (entity.locked === true && hasNoLock(settings));
}

/**
 * List the cohorts whose observed answers changed since the saved report.
 * "Lost coverage" only compares with SDK 0.11 and counts all evidence together,
 * so a derived answer could otherwise hide the loss of an observed one.
 */
export function observedChanges(previous, current) {
    const changes = [];
    for (const [cohort, { rows }] of Object.entries(current)) {
        for (const { region, plan, observed } of rows) {
            const prior = previous[cohort]?.rows.find((row) => row.region === region && row.plan === plan);
            if (prior && prior.observed !== observed) changes.push({ cohort, region, plan, before: prior.observed, after: observed });
        }
    }
    return { changes, losses: changes.filter(({ before, after }) => after < before) };
}

/** One line per cohort and plan. Regions never change a permission. */
export function coverageSummary(previous, current) {
    const signed = (n) => n === 0 ? "no change" : (n > 0 ? "+" : "") + n;
    return Object.entries(current).flatMap(([cohort, { total, rows }]) => rows.filter(({ region }) => region === "global").map((row) => {
        const prior = previous?.[cohort]?.rows.find(({ region, plan }) => region === row.region && plan === row.plan);
        return [cohort + " " + row.plan + " of " + total + ":",
            "observed " + row.observed + (prior ? " (" + signed(row.observed - prior.observed) + ")" : "") + ",",
            ...DERIVED_RULES.map((rule) => "derived/" + rule + " " + row.derivedByRule[rule] + ","),
            "documented " + row.documented + ", inferred " + row.inferred + ",",
            "unknown " + row.unknown + " (" + row.inapplicableUnknown + " not applicable, " + row.addressableUnknown + " addressable)"].join(" ");
    }));
}

/**
 * Split the predictions that a held-out run did not measure. A locked entry
 * can't exist in a workspace without a lock, so no run could have measured it.
 * Every other observed, documented or inferred prediction must be measured.
 */
export function splitGaps(gaps, settings) {
    const lockless = hasNoLock(settings);
    const result = { missing: [], derived: [], impossible: [] };
    for (const gap of gaps) {
        result[gap.evidence === "derived" ? "derived" : lockless && gap.entity.locked === true ? "impossible" : "missing"].push(gap);
    }
    return result;
}

function trainedBefore(data, recorded, time) {
    const actions = new Set(), later = new Set();
    for (const [action, , , , , source] of data.rows) {
        (recorded.get(data.sources[source]) < time ? actions : later).add(action);
    }
    return { actions, later: [...later].filter((action) => !actions.has(action)).sort() };
}

function minimumDistance(settings, profiles) {
    return Math.min(...profiles.map((profile) => settingsDistance(settings, profile.settings)));
}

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
        if (primary.length !== 1) continue;
        for (const file of [...audits, ...supplements]) {
            assert.ok(times.get(file) > times.get(primary[0]), "stale held-out supplement " + file);
        }
    }
    return [...cohorts].sort(([a], [b]) => a.localeCompare(b));
}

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

function validateProfiles(data, panel, lookup, { diagnostic = false } = {}) {
    const ledger = read("spec/evidence/live-probe-ledger.json").elevation.runs;
    const recorded = new Map(ledger.map(({ cassette, recordedAt }) => [cassette, Date.parse(recordedAt)]));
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
        const observedRoles = new Set(), answers = new Map();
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
                        answers.set(bare, alternate);
                    }
                    const prediction = lookup(action, candidate);
                    if (prediction.status !== "unknown") {
                        assert.ok(panel.has(key), "prediction outside the common question panel");
                        verified.get(role).add(key);
                        answers.set(key, prediction);
                        if (prediction.evidence === "observed") observedRoles.add(role);
                    }
                }
                pairs.add(action + "/" + role);
                actions.add(action);
                if (action === "auditLogReport.search") auditRoles.add(role);
            }
        }
        const gaps = splitGaps(uncovered(panel, profile, measured, lookup), profile.settings);
        const actorGaps = { missing: [], derived: [], impossible: [] };
        result.callerOnlyByRole = {};
        for (const [role, settings] of actorProfiles) {
            const queries = new Map([...panel].filter(([, q]) => q.role === role));
            const caller = { ...profile, settings };
            const seen = actorMeasured.get(role);
            const split = splitGaps(uncovered(queries, caller, seen, lookup), settings);
            for (const [kind, items] of Object.entries(split)) actorGaps[kind].push(...items);
            let extra = 0;
            for (const [key, { action, entity }] of queries) {
                if (!seen.has(key) || verified.get(role).has(key)) continue;
                if (lookup(action, { ...caller, role, entity }).status !== "unknown") extra++;
            }
            result.callerOnlyByRole[role] = extra;
        }
        result.callerOnly = Object.values(result.callerOnlyByRole).reduce((a, b) => a + b, 0);
        result.unverifiedActorPredictions = actorGaps.missing.length;
        result.unmeasuredActorDerived = actorGaps.derived.length;
        result.impossibleActorPredictions = actorGaps.impossible.length;
        Object.assign(result, { actions: actions.size, pairs: pairs.size, distinct: measured.size, unverified: gaps.missing.length });
        const unmeasured = countEvidence(gaps.derived.map((gap) => lookup(gap.action, { ...profile, ...gap })));
        Object.assign(result, { unmeasuredDerived: unmeasured.derived, unmeasuredDerivedByRule: unmeasured.derivedByRule, unmeasuredDerivedRuleA: unmeasured.derivedRuleA,
            unmeasuredDerivedRuleB: unmeasured.derivedRuleB, impossiblePredictions: gaps.impossible.length });
        const trained = trainedBefore(data, recorded, recorded.get(primary[0]));
        result.laterActions = trained.later;
        result.distinctPredictionsByRole = Object.fromEntries([...verified].map(([role, keys]) => [role, keys.size]));
        result.distinctPredictions = Object.values(result.distinctPredictionsByRole).reduce((a, b) => a + b, 0);
        const counts = countEvidence(answers.values());
        assert.equal(answers.size, result.distinctPredictions);
        assert.equal(counts.unknown, 0);
        Object.assign(result, { distinctObserved: counts.observed, distinctDerived: counts.derived, distinctDerivedByRule: counts.derivedByRule,
            distinctDerivedRuleA: counts.derivedRuleA, distinctDerivedRuleB: counts.derivedRuleB,
            distinctDocumented: counts.documented, distinctInferred: counts.inferred });
        if (diagnostic) {
            console.info(label, { ...result, supplements: supplements.length, audits: audits.length });
            for (const [name, split] of [["", gaps], [" on actor settings", actorGaps]]) {
                for (const [kind, items] of Object.entries(split)) {
                    if (items.length) console.info("Not measured" + name + " (" + kind + ")", items.map(({ action, role, entity }) => [action, role, entity]));
                }
            }
        } else {
            assert.equal(audits.length, roles.length);
            assert.deepEqual([...auditRoles].sort(), [...roles].sort());
            for (const action of trained.actions) {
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

const actorFile = /^capabilities-validation-sweep-(admin|team-manager-project-manager)-(reference|heldout-[a-z])-\d{17}\.json$/;
const actorRuns = [...["reference", "heldout-a", "heldout-b", "heldout-c", "heldout-d", "heldout-e"].map((label) => "admin/" + label),
    "team-manager-project-manager/heldout-a"];

export function actorLookup(lookup) {
    return (action, { role, ...context }) => lookup(action, { ...context, ...roleContext(role) });
}

/**
 * Score a run that measured one actor next to the owner. Each request is
 * compared with the SDK's answer for that actor. An admin's requests are also
 * paired with the owner's requests in the same order.
 */
export function scoreActorRun(run, actor, lookup, panel, reference = run) {
    assert.equal(run.rows.at(-1)?.observed, "settings-unchanged", "unfinished actor run");
    const measurements = (capture) => capture.rows.flatMap((row, index) => {
        if (!isMeasurement(row) || canonicalRole(row.role) !== actor) return [];
        return [{ row, ...measurementContext(capture, row, index) }];
    });
    const rows = measurements(run);
    assert.ok(rows.length, "no measurements for " + actor);
    const expected = new Map(measurements(reference).map(({ action, context: { entity } }) =>
        [questionKey(action, actor, entity), { action, role: actor, entity }]));
    const { mismatches } = validateSweep(run, true, lookup, panel);
    const failed = new Set(mismatches.filter((item) => item.role === actor).map(({ index }) => index));
    const views = validationViews(run, panel);
    const measured = new Set(), caller = new Set();
    const answers = rows.map(({ action, context }) => {
        for (const { context: input, actor: own } of views.candidates(action, context)) {
            const seen = own ? caller : measured;
            seen.add(questionKey(action, actor, input.entity));
            const bare = roleOnlyPrediction(action, input, lookup);
            if (bare) seen.add(questionKey(action, actor, bare.entity));
        }
        return lookup(action, context);
    });
    const profile = rows[0].context;
    const settings = views.actors.get(actor);
    const result = {
        requests: run.rows.length, probes: rows.length, errors: failed.size, ...countEvidence(answers),
        unverified: uncovered(expected, profile, measured, lookup).length,
        unverifiedActorPredictions: settings ? uncovered(expected, { ...profile, settings }, caller, lookup).length : 0,
    };
    result.predicted = rows.length - result.unknown;
    if (actor !== "admin") return result;
    const owner = run.rows.filter((row) => isMeasurement(row) && row.role === "owner");
    assert.deepEqual(rows.map(({ row }) => row.operationId), owner.map((row) => row.operationId), "unpaired admin measurements");
    result.ownerPairs = rows.length;
    result.ownerDifferences = rows.filter(({ row }, i) => row.status !== owner[i].status).length;
    return result;
}

function validateActors(data, panel, canPerform) {
    const ledger = read("spec/evidence/live-probe-ledger.json").elevation.runs;
    const lookup = actorLookup(canPerform), completed = new Map(), interrupted = [];
    for (const { cassette, feature } of ledger) {
        const match = actorFile.exec(cassette.split("/").at(-1));
        if (!match) continue;
        assert.ok(!data.sources.includes(cassette) && !data.settings.sources.includes(cassette), "validation leakage");
        const key = match[1] + "/" + match[2];
        if (feature !== "capabilities-validation") interrupted.push([key, cassette]);
        else {
            assert.ok(!completed.has(key), "expected one completed run for " + key);
            completed.set(key, cassette);
        }
    }
    assert.deepEqual([...completed.keys()].sort(), [...actorRuns].sort());
    for (const [key, cassette] of interrupted) {
        const retry = completed.get(key);
        assert.ok(retry > cassette, "actor run requires a new run of " + cassette);
        const prior = read(cassette);
        if (prior.rows.some(isValidationAttempt)) confirmRerun(prior, read(retry), lookup, panel);
    }
    const admin = read(completed.get("admin/reference"));
    const combined = read(data.sources.find(source => source.includes("/capabilities-sweep-team-manager-project-manager-reference-")));
    return actorRuns.map((key) => {
        const [name, label] = key.split("/");
        const actor = name === "admin" ? name : canonicalRole("team_manager+project_manager");
        const source = completed.get(key), run = read(source);
        for (const row of run.rows) if (row.role) row.role = canonicalRole(row.role);
        const result = { actor, label, source, distance: minimumDistance(run.settings[run.rows[0].settings], data.profiles),
            ...scoreActorRun(run, actor, lookup, panel, actor === "admin" ? admin : combined) };
        assert.equal(result.unverified, 0, "missing actor comparison in " + source);
        assert.equal(result.unverifiedActorPredictions, 0, "missing caller comparison in " + source);
        assert.equal(result.errors, 0, "actor validation mismatch in " + source);
        assert.equal(result.ownerDifferences ?? 0, 0, "admin and owner differ in " + source);
        return result;
    });
}

function originalCases(data, lookup, { verifyAll = false } = {}) {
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
            let total = 0, inapplicableUnknown = 0;
            function* answers() {
                for (const { settings, recordedSettings, panel } of profiles) {
                    for (const { action, role, entity } of panel) {
                        const answer = lookup(action, { settings, recordedSettings, plan, region, role, entity, tokenType: "apiKey" });
                        if (answer.status === "unknown" && isInapplicable(entity, settings)) inapplicableUnknown++;
                        total++;
                        yield answer;
                    }
                }
            }
            const counts = countEvidence(answers());
            rows.push({ region, plan, known: total - counts.unknown, ...counts,
                inapplicableUnknown, addressableUnknown: counts.unknown - inapplicableUnknown });
        }
    }
    return rows;
}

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

export function settingCoverage({ actions, rows, settings }) {
    const observed = new Set(rows.filter(([, role]) => roles.includes(role)).map(([action]) => action));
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
        referenceProfile, validation: results, actorValidation: validateActors(data, panel, canPerform),
        coverage: {},
    };
    const queries = [...panel.values()];
    const cross = (p) => ({ settings: p.settings, recordedSettings: p.recordedSettings, panel: queries });
    const original = originalCases(data, canPerform, { verifyAll: true });
    for (const [name, set] of [
        ["original", original], ["recorded", data.profiles.map(cross)], ["heldOut", profiles.map(cross)],
    ]) {
        const expectedPrior = name === "recorded" ? priorAnswers(original, set) : name === "original" ? 2520 : 0;
        const old = baseline ? coverage(set, baseline.canPerform) : stored.coverage[name].rows;
        const current = coverage(set, canPerform);
        report.coverage[name] = {
            profiles: set.length, total: set.reduce((count, p) => count + p.panel.length, 0),
            rows: current.map(({ region, plan, known, ...counts }, index) => {
                const prior = old[index];
                assert.equal(region, prior.region);
                assert.equal(plan, prior.plan);
                const count = baseline ? prior.known : prior.before;
                assert.equal(count, region === "global" && plan === "TRIAL" ? expectedPrior : 0,
                    "unexpected 0.11.0 coverage");
                assert.ok(known >= count, "lost coverage");
                assert.equal(known, current.find((r) => r.region === "global" && r.plan === plan).known,
                    "permission coverage changed with region");
                return { region, plan, before: count, ...counts };
            }),
        };
    }
    const live = report.coverage.heldOut.rows.find((row) => row.plan === "TRIAL" && row.region === "global");
    const sum = (...keys) => results.reduce((n, r) => n + keys.reduce((total, key) => total + r[key], 0), 0);
    assert.equal(live.observed, sum("distinctObserved", "impossiblePredictions"), "unverified observed coverage");
    for (const rule of DERIVED_RULES) {
        const expected = results.reduce((n, r) => n + r.distinctDerivedByRule[rule] + r.unmeasuredDerivedByRule[rule], 0);
        assert.equal(live.derivedByRule[rule], expected, "unaccounted refusals from the rule " + rule);
    }
    assert.equal(live.documented, sum("distinctDocumented"), "unverified documented coverage");
    assert.equal(live.inferred, sum("distinctInferred"), "unverified inferred coverage");
    return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const args = process.argv.slice(2);
    const allowLoss = args.includes("--allow-observed-loss");
    const [mode, before, ...rest] = args.filter((arg) => arg !== "--allow-observed-loss");
    if (!["--check", "--write", "--refresh", "--gaps"].includes(mode) || rest.length || Boolean(before) !== (mode === "--write") ||
        (allowLoss && !["--write", "--refresh"].includes(mode))) {
        throw new Error("Use --write PATH_TO_SDK_0.11_ESM_CAPABILITIES, --refresh, --check or --gaps. " +
            "Add --allow-observed-loss to --write or --refresh to save fewer observed answers than the last report");
    }
    const result = await report({ before, diagnostic: mode === "--gaps" });
    if (result) {
        const saved = read(reportFile);
        for (const line of coverageSummary(saved.coverage, result.coverage)) console.info(line);
        const { losses } = observedChanges(saved.coverage, result.coverage);
        for (const { cohort, region, plan, before: prior, after } of losses) {
            console.warn("Observed answers lost:", cohort, plan, region, prior, "->", after);
        }
        assert.ok(allowLoss || !losses.length, "observed answers were lost since the saved report");
        const guide = new URL("docs/capabilities.md", root);
        const current = readFileSync(guide, "utf8");
        const updated = withCoverage(current, result);
        if (mode !== "--check") {
            writeFileSync(new URL(reportFile, root), JSON.stringify(result, null, 2) + "\n");
            writeFileSync(guide, updated);
        } else {
            assert.deepEqual(result, read(reportFile), "capability coverage is stale");
            assert.equal(updated, current, "docs/capabilities.md coverage is stale");
        }
        console.info(result.panel.questions, "questions across", result.validation.length, "held-out profiles and",
            result.actorValidation.length, "admin or combined-role runs verified.");
    }
}
