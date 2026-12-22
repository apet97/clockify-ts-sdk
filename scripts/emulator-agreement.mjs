#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread } from "node:worker_threads";

import { checkLedger } from "./model/recordings.mjs";
import { verifyPools } from "./model/pools.mjs";
import { registeredCapabilities } from "./generate-capabilities.mjs";
import { MEASURED_FOLDERS, measuredAnswers } from "./model/measured-refusals.mjs";
import { outcomeClaims } from "./emulator-agreement-claims.mjs";
import { compareRecording, metrics, observedSupport, operationIndex, partition } from "./emulator-agreement-recordings.mjs";
import { recordTotalVisibility, recordVisibility, totalVisibilityTrial, visibilityTrial } from "./emulator-agreement-timing.mjs";

const root = new URL("../", import.meta.url);
const base = "spec/evidence/";
const captures = base + "cassettes/elevation/";
const matrix = base + "role-access-matrix.json";
const ledger = base + "live-probe-ledger.json";
const output = base + "emulator-agreement.json";
const budgetFile = base + "agreement-budget.json";
const abstainedFile = base + "agreement-abstained.json";
const docs = "docs/emulator-agreement.md";
const reasonsFolder = base + "agreement-reasons/";
const openFile = reasonsFolder + "open.json";
// The policy files a prediction may cite: the plan matrix (the twin's plan refusals) and the recorded role rules.
const sources = ["spec/model/plans.json", base + "capability-roles.json"];
const read = (file) => readFileSync(new URL(file, root));
const list = (dir) => readdirSync(new URL(dir, root)).filter((name) => !name.startsWith(".")).sort();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fileName = /^[a-z0-9][a-z0-9._-]*\.json$/;
const partitions = {
    historical: "Historical role matrix",
    training: "Training pool",
    interrupted: "Interrupted training runs",
    heldOut: "Held-out recordings",
    timing: "Timing experiments",
    other: "Other recordings",
};

export { partition };

class BenchmarkError extends Error {}
function requireThat(condition, message) {
    if (!condition) throw new BenchmarkError(message);
}

/**
 * `answers(file)` gives the operation, the HTTP status, the error code and the `support` that the row shows (observedSupport) for each row
 * of a recording, or undefined for a file without rows. A row of the historical matrix also has its `scenario`, the name
 * that a citation may use.
 */
/** The behaviour model derives its claims from these pools and from measured recordings, never from a held-out one. */
const claimable = (records, file) => !records.has(file) || ["training", "historical", "interrupted"].includes(partition(records.get(file)));

export function checkProvenance(records, evidence, policyFiles = [], settingSources = [], answers = () => undefined) {
    for (const source of settingSources) {
        const recording = records.get(source);
        requireThat(recording && partition(recording) === "training", "invalid or withheld settings comparison");
    }
    for (const kind of ["timing", "totals"]) {
        const timing = new Set([...records.values()].filter(r => r.feature === "testkit-" + kind).map(r => r.cassette));
        for (const { file, sha256 } of evidence[kind] ?? []) {
            const recording = records.get(file);
            requireThat(timing.delete(file) && recording.sha256 === sha256 && partition(recording) === "timing",
                "invalid or withheld timing source");
        }
        requireThat(!timing.size, "unaccounted timing source");
    }
    const allowed = new Map();
    for (const { file, sha256 } of evidence.sources) {
        const recording = records.get(file);
        requireThat(recording && recording.sha256 === sha256 &&
            ["historical", "training"].includes(partition(recording)), "unregistered, changed or held-out emulator source");
        allowed.set(file, recording.calls);
    }
    const cite = (citation) => {
        const [file, reference, extra] = (citation ?? "").split("#");
        // A row is cited as rows/N, or as the JSON pointer /rows/N that the role matrix (spec/model/roles.json) uses.
        const row = /^\/?rows\/(\d+)$/.exec(reference);
        const inFile = row && Number(row[1]) < allowed.get(file);
        const observed = extra === undefined && allowed.has(file) && (file === matrix
            ? /^[a-z]+\/[a-z_]+\/[a-z_.]+$/.test(reference) || inFile
            : inFile);
        const policy = extra === undefined && policyFiles.includes(file) &&
            (/^\/(actions|rules|creation|sources)\/[\w.]+$/.test(reference) || /^\/admin(\/(exceptions|recordedExceptions)\/\d+)?$/.test(reference));
        return { file, row, observed, policy };
    };
    // The cited row must show the answer of the prediction: the same operation and the same HTTP status. Without a status,
    // the row must show the same permission or restriction. A missing object or a server error shows neither. A derived
    // refusal has a rule that names the refusal, so its row can also be a 400 with code 501 that has no label.
    const shows = (citation, { status, http, evidence }, action) => {
        const [file, reference, extra] = (citation ?? "").split("#");
        const row = /^\/?rows\/(\d+)$/.exec(reference ?? "");
        const answer = extra === undefined && (row ? answers(file)?.[Number(row[1])] :
            answers(file)?.find(({ scenario }) => scenario !== undefined && scenario === reference));
        if (!answer || !action || answer.action !== action) return false;
        return http !== null ? answer.status === http : answer.support === status ||
            (evidence === "derived" && answer.status === 400 && answer.code === 501);
    };
    let refusals;
    const proves = ({ rule, derivedFrom }, action, role) => {
        if (!action || !role || !derivedFrom.every(anchor => cite(anchor).observed)) return false;
        refusals ??= Map.groupBy(registeredCapabilities().derived.rules, item => item.action);
        const roles = role.split("+");
        const matching = (refusals.get(action) ?? []).filter(item => item.rule === rule &&
            (roles.includes(item.role) || (item.role === "owner" && roles.includes("admin"))) &&
            item.derivedFrom.every(anchor => derivedFrom.includes(anchor)));
        return derivedFrom.every(anchor => matching.some(item => item.derivedFrom.includes(anchor)));
    };
    return (prediction, action = prediction?.action, role = prediction?.role, { modeled = false, recorded } = {}) => {
        if (!prediction) return;
        const { status, http, code, source, httpSource, entryReceiptSource } = prediction;
        const answered = Number.isInteger(http) && http >= 100 && http < 600;
        requireThat((answered || http === null) && ((answered && Number.isSafeInteger(code)) || code === null) &&
            (status !== "unknown" || (!answered && code === null)), "invalid emulator prediction");
        if (modeled) {
            requireThat(source ? claimable(records, source.split("#")[0]) && shows(source, prediction, action) :
                answered && Number.isInteger(recorded) && http !== recorded,
            "an answer of the behaviour model needs a recorded row that shows it, or one that disproves it");
            return;
        }
        if (prediction.evidence === "derived") {
            const { derivedFrom } = prediction;
            requireThat(status === "restricted" && !answered && Array.isArray(derivedFrom) &&
                source && source === derivedFrom[0] && proves(prediction, action, role),
                "derived refusal needs a rule and observed training rows without an HTTP prediction");
        }
        if (!source && status === "unknown" && entryReceiptSource === undefined && httpSource === undefined) return;
        const { file, row, policy, ...cited } = cite(source);
        // A measured recording is no benchmark recording, so it has no pool. A benchmark recording counts by its pool: a rule
        // of the emulator may cite a training run that evidence.sources does not name, also one that stopped early.
        const citable = !records.has(file) || ["training", "interrupted"].includes(partition(records.get(file)));
        const observed = cited.observed || (Boolean(source) && citable && shows(source, prediction, action));
        const named = `: ${action} ${http ?? status} from ${source ?? "no source"}`;
        requireThat(observed || policy, "prediction cites a missing, invalid or withheld source" + named);
        requireThat(!cited.observed || shows(source, prediction, action), "prediction cites a row that shows another answer" + named);
        requireThat(httpSource === undefined ? observed || http === null :
            policy && answered && cite(httpSource).observed && shows(httpSource, prediction, action),
        "HTTP prediction needs an observed training reply");
        if (entryReceiptSource !== undefined) {
            const prior = /^([^#]+)#rows\/(\d+)$/.exec(entryReceiptSource);
            requireThat(http === 204 && observed && row && prior?.[1] === file && Number(prior[2]) < Number(row[1]),
                "entry confirmation must precede the DELETE in the same training recording");
        }
    };
}

const webhookFixtures = "wrapper/tests/fixtures/webhook-events/";
const tagDelivery = webhookFixtures + "new-tag.json";
const timeEntryDelivery = webhookFixtures + "new-time-entry.json";
function recordedDeliveries(index) {
    const recorded = {};
    for (const name of list(webhookFixtures)) {
        requireThat(fileName.test(name), "unexpected delivery fixture");
        const path = webhookFixtures + name;
        const item = index(path);
        if (item.source?.startsWith("constructed ")) continue;
        requireThat([tagDelivery, timeEntryDelivery].includes(path) && item.source?.startsWith("recorded from a live delivery"),
            "new webhook delivery needs an agreement comparison");
        recorded[path] = item;
    }
    requireThat(recorded[tagDelivery] && recorded[timeEntryDelivery], "missing recorded delivery");
    return recorded;
}
const sameKeys = (a, b) => a.length === b.length && a.every((key, i) => b[i] === key);
const difference = (recorded, actual) => ({
    missing: recorded.filter(key => !actual.includes(key)), extra: actual.filter(key => !recorded.includes(key)),
});
const kind = value => Array.isArray(value) ? "array" : typeof value;
function nestedDifference(recorded, actual, path, found) {
    if (recorded === null || actual === null) return found;
    if (kind(recorded) !== kind(actual)) return { ...found, types: [...found.types, path] };
    if (Array.isArray(recorded)) return recorded.length && actual.length ? nestedDifference(recorded[0], actual[0], path + "[]", found) : found;
    if (typeof recorded !== "object") return found;
    const keys = difference(Object.keys(recorded), Object.keys(actual));
    return Object.keys(recorded).filter(key => key in actual).reduce(
        (result, key) => nestedDifference(recorded[key], actual[key], path + "." + key, result),
        { missing: [...found.missing, ...keys.missing.map(key => path + "." + key)],
            extra: [...found.extra, ...keys.extra.map(key => path + "." + key)], types: found.types });
}

export async function compareTagDelivery({ createClockifyEmulator }, fixture) {
    const events = [];
    const local = createClockifyEmulator({ onWebhook: async request => {
        events.push({ headers: request.headers, payload: await request.json() });
        return new Response(null, { status: 200 });
    } });
    try {
        async function create(resource, body) {
            const res = await local.fetch("/workspaces/" + local.workspaceId + "/" + resource,
                { method: "POST", body: JSON.stringify(body) });
            requireThat(res.status === 201, "local delivery fixture was not created");
            return res.json();
        }
        const hook = await create("webhooks", { name: "Tag observer", webhookEvent: "NEW_TAG",
            url: "https://never-contact.invalid/receive", triggerSourceType: "WORKSPACE_ID", triggerSource: [] });
        const tag = await create("tags", { name: "Delivery sample" });
        await local.advance(0);
        const { headers, payload } = events[0] ?? {};
        const recorded = new Headers(fixture.headers);
        const payloadKeys = Object.keys(fixture.payload).sort();
        const actualKeys = Object.keys(payload ?? {}).sort();
        const checks = {
            once: events.length === 1,
            headerNames: sameKeys([...recorded.keys()], [...(headers?.keys() ?? [])]),
            contentType: headers?.get("Content-Type") === recorded.get("Content-Type"),
            event: headers?.get("Clockify-Webhook-Event-Type") === recorded.get("Clockify-Webhook-Event-Type"),
            actionUrl: headers?.get("Action-Url") === recorded.get("Action-Url"),
            signed: Boolean(hook.authToken && fixture.expectedToken) &&
                recorded.get("Clockify-Signature") === fixture.expectedToken && headers?.get("Clockify-Signature") === hook.authToken,
            idempotency: Boolean(recorded.get("Idempotency-Key") && headers?.get("Idempotency-Key")),
            payloadKeys: sameKeys(actualKeys, payloadKeys),
            identity: Boolean(payload && payload.id === tag.id && payload.workspaceId === local.workspaceId &&
                payload.name === tag.name && payload.archived === fixture.payload.archived),
        };
        return { file: tagDelivery, checks, matched: Object.values(checks).every(Boolean) };
    } finally {
        await local.close();
    }
}

export async function compareTimeEntryDelivery({ emulateAddon }, fixture) {
    const events = [];
    const local = emulateAddon({ rateLimit: false, manifest: { key: "agreement.delivery", scopes: ["TIME_ENTRY_WRITE"],
        webhooks: [{ event: "NEW_TIME_ENTRY", path: "/entries" }] }, handler: async request => {
        events.push({ headers: request.headers, payload: await request.json() });
        return new Response(null, { status: 200 });
    } });
    try {
        const { start, end } = fixture.payload.timeInterval;
        const res = await local.fetch(local.backendUrl + "/workspaces/" + local.workspaceId + "/time-entries", {
            method: "POST", headers: { "X-Addon-Token": local.authToken },
            body: JSON.stringify({ start, end, description: fixture.payload.description, projectId: local.fixtures.projects.public.id }),
        });
        requireThat(res.status === 201, "local delivery fixture was not created");
        const entry = await res.json();
        const { headers, payload } = events[0] ?? {};
        const recorded = new Headers(fixture.headers);
        const differences = {
            headers: difference([...recorded.keys()], [...(headers?.keys() ?? [])]),
            payload: difference(Object.keys(fixture.payload).sort(), Object.keys(payload ?? {}).sort()),
            nested: Object.keys(fixture.payload).filter(key => key in (payload ?? {})).reduce(
                (found, key) => nestedDifference(fixture.payload[key], payload[key], key, found), { missing: [], extra: [], types: [] }),
        };
        const checks = {
            once: events.length === 1,
            headerNames: !differences.headers.missing.length && !differences.headers.extra.length,
            contentType: headers?.get("Content-Type") === recorded.get("Content-Type"),
            event: headers?.get("Clockify-Webhook-Event-Type") === recorded.get("Clockify-Webhook-Event-Type"),
            payloadKeys: !differences.payload.missing.length && !differences.payload.extra.length,
            nestedFields: Object.values(differences.nested).every(paths => !paths.length),
            identity: Boolean(payload && payload.id === entry.id && payload.workspaceId === local.workspaceId &&
                payload.projectId === entry.projectId && payload.description === fixture.payload.description),
        };
        return { file: timeEntryDelivery, checks, differences, matched: Object.values(checks).every(Boolean) };
    } finally {
        await local.close();
    }
}

function auxiliary(index, oldRows) {
    const manifest = index(base + "live-evidence-manifest.json");
    const differential = index(base + "live-differential-receipt.json");
    const campaign = index(base + "live-evidence-campaign-receipt.json");
    const tally = (items, key) => Object.fromEntries(Object.entries(Object.groupBy(items, r => r[key]))
        .map(([label, group]) => [label, group.length]));
    requireThat(oldRows.every(row => row.status === null), "new HTTP evidence in legacy fixture ledger needs scoring");
    const artifacts = (directory) => list(directory).filter(f => f !== "elevation").map(name => {
        requireThat(fileName.test(name), "unexpected supplemental recording name");
        const path = directory + name;
        const artifact = index(path);
        requireThat(!Object.hasOwn(artifact, "status") && !Object.hasOwn(artifact, "http"),
            "new HTTP evidence in fixture directory needs scoring");
        return path;
    });
    return {
        manifest: { file: base + "live-evidence-manifest.json", records: tally(manifest.operations, "status") },
        campaign: { file: base + "live-evidence-campaign-receipt.json", successes: campaign.outcomes.liveSuccessCount,
            deferred: campaign.outcomes.deferredProbeFailures, unexpected: campaign.outcomes.unexpectedProbeFailures },
        differential: { file: base + "live-differential-receipt.json",
            checked: differential.checked.length, skipped: differential.skipped.length },
        fixtureLedger: { file: ledger, records: tally(oldRows, "bucket") },
        fixtures: artifacts(base + "fixtures/"), replayExamples: artifacts(base + "cassettes/"),
    };
}

export function recordingInventory(readInput = read) {
    const inputs = createHash("sha256");
    const index = (path,bytes=readInput(path)) => {
        inputs.update(path + "\n" + sha256(bytes) + "\n");
        return JSON.parse(bytes);
    };
    const snapshot=readInput(ledger);
    checkLedger(snapshot);
    const registry = index(ledger,snapshot);
    verifyPools(registry.elevation);
    const catalog = index("spec/surface/operation-parity.json");
    const matrixBytes=readInput(matrix);
    const legacy = index(matrix,matrixBytes);
    const historical = registry.additional.find(entry => entry.cassette === matrix);
    requireThat(historical?.pool === "historical" && historical.calls === legacy.rows.length &&
        historical.sha256 === sha256(matrixBytes), "unregistered or changed historical matrix");
    const records = new Map([[matrix, historical]]);
    const files = new Set(list(captures));
    for (const entry of registry.elevation.runs) {
        const file = entry.cassette.slice(captures.length);
        requireThat(fileName.test(file) && entry.cassette === captures + file && files.delete(file),
            "missing or duplicated elevation recording");
        records.set(entry.cassette, entry);
    }
    requireThat(!files.size, "unregistered elevation recording");
    const policyFiles = sources.filter(file => existsSync(new URL(file, root)));
    for (const file of policyFiles) index(file);
    const settings = base + "capability-settings.json";
    const settingSources = existsSync(new URL(settings, root)) ? index(settings).sources : [];
    return { records, additional: new Map(registry.additional.map(entry => [entry.cassette, entry])),
        legacy, policyFiles, settingSources, actionFor: operationIndex(catalog.operations),
        operationIds: new Map(catalog.operations.map(({ sdk, operationId }) => [sdk.slice("client.".length), operationId])),
        deliveries: recordedDeliveries(index), supplemental: auxiliary(index, registry.rows), inputSha256: inputs.digest("hex") };
}

export function loadRecording(record, legacy) {
    if (record.cassette === matrix) return legacy;
    const bytes = read(record.cassette);
    requireThat(sha256(bytes) === record.sha256, "changed elevation recording");
    const run = JSON.parse(bytes);
    requireThat(run.schemaVersion === 1 && run.workspaceIdSha256 === record.workspaceIdSha256 &&
        run.recordedAt === record.recordedAt && run.feature === record.feature && run.rows.length === record.calls,
    "elevation recording differs from registration");
    return run;
}

function counts() {
    return { rows: 0, responses: 0,
        ...Object.fromEntries(metrics.map(key => [key, { compared: 0, matched: 0 }])) };
}

function add(group, row) {
    group.rows++;
    if (row.http !== null) group.responses++;
    for (const metric of metrics) {
        if (typeof row.results[metric] === "boolean") {
            group[metric].compared++;
            if (row.results[metric]) group[metric].matched++;
        }
    }
}

const columns = ["source", "partition", "rows", "responses",
    ...metrics.flatMap(key => [key + ".compared", key + ".matched"])];

/** The reason of a row that the emulator refuses with its local 501. It is open work on the emulator. */
const abstention = "transport-abstained";

export function scorecard() {
    const totals = counts();
    const cohorts = Object.fromEntries(Object.keys(partitions).map(key => [key, counts()]));
    const omitted = Object.fromEntries(metrics.map(k => [k, {}]));
    const differences = Object.fromEntries(metrics.map(k => [k, []]));
    const abstained = Object.create(null);
    const byAction = Object.create(null), byInput = {}, byRole = {}, holdoutProfiles = {}, recordings = [], disagreements = [];
    const transient = Object.fromEntries(Object.keys(transientKinds).map(kind => [kind, []]));
    const groups = new Map(), rowsOf = new Map();
    const decisions = Object.fromEntries(Object.keys(decisionKinds).map(name => [name, { compared: 0, matched: 0 }]));
    const result = { totals, decisions, cohorts, holdoutProfiles, byAction, byInput, byRole, omitted, abstained, differences, transient, disagreements, columns, recordings };
    return {
        result,
        /** The rows of each disagreement group. The report keeps one example only. */
        rowsOf,
        recording(record) {
            const lane = partition(record);
            const group = counts();
            const label = /-(?:sweep|audit)-(holdout-[a-z0-9]+)-/.exec(record.cassette)?.[1];
            const profile = lane === "heldOut" && label ? holdoutProfiles[label] ??= {
                ...counts(), files: 0, incomplete: 0, disagreements: 0,
            } : undefined;
            if (profile) {
                profile.files++;
                if (record.feature.endsWith("-incomplete")) profile.incomplete++;
                if (record.feature.endsWith("-mismatch")) profile.disagreements++;
            }
            return {
                append(row) {
                    requireThat(row.index === group.rows && metrics.every(name =>
                        typeof row.results[name] === "boolean" || typeof row.results[name] === "string"),
                    "missing, duplicated or incomplete benchmark row");
                    const reference = record.cassette + "#rows/" + row.index;
                    for (const counter of [totals, cohorts[lane], group, byInput[row.kind] ??= counts(),
                        byRole[row.role] ??= counts()]) add(counter, row);
                    if (profile) add(profile, row);
                    if (row.action) add(byAction[row.action] ??= counts(), row);
                    if (row.action?.startsWith("reports.") && typeof row.results.fields === "boolean") {
                        const reports = result.reportFields ??= {};
                        const actions = reports[lane] ??= {};
                        const fields = actions[row.action] ??= { compared: 0, matched: 0 };
                        fields.compared++;
                        if (row.results.fields) fields.matched++;
                    }
                    if (typeof row.results.http === "boolean") {
                        decisions[row.decision].compared++;
                        if (row.results.http) decisions[row.decision].matched++;
                    }
                    if (row.results.http === false) {
                        const { kind = "unexplained", retry } = row.transient ?? {};
                        transient[kind].push({ row: reference, status: row.http,
                            ...(retry !== undefined && { retry: record.cassette + "#rows/" + retry }) });
                    }
                    const failed = metrics.filter(key => row.results[key] === false);
                    if (failed.length) {
                        const result = { action: row.action, metrics: failed, observed: row.http,
                            ...(failed.includes("http") && { predicted: row.predicted.http }),
                            ...(failed.includes("transport") && { transport: row.transport }),
                            ...(failed.includes("fields") && { fields: row.differingFields }) };
                        const key = JSON.stringify(result);
                        if (!groups.has(key)) {
                            const detail = { ...result, count: 0, example: reference };
                            groups.set(key, detail);
                            rowsOf.set(detail, new Set());
                            disagreements.push(detail);
                        }
                        groups.get(key).count++;
                        rowsOf.get(groups.get(key)).add(reference);
                    }
                    for (const metric of metrics) {
                        const outcome = row.results[metric];
                        if (typeof outcome === "string") {
                            const skip = omitted[metric][outcome] ??= { count: 0, example: reference };
                            skip.count++;
                            if (outcome === abstention) {
                                const open = abstained[row.action] ??= { example: reference };
                                open[metric] = (open[metric] ?? 0) + 1;
                            }
                        } else if (!outcome) {
                            differences[metric].push(reference);
                        }
                    }
                },
                finish() {
                    requireThat(group.rows === record.calls, "benchmark omitted a registered call");
                    recordings.push([record.cassette, lane, group.rows, group.responses,
                        ...metrics.flatMap(key => [group[key].compared, group[key].matched])]);
                },
            };
        },
    };
}

/** The operation, HTTP status and support of each row of a recording: of a benchmark recording, or of a measured one. */
function recordedAnswers({ records, additional, legacy, actionFor }) {
    const files = new Map();
    const load = (file) => {
        if (records.has(file)) {
            return loadRecording(records.get(file), legacy).rows.map((row, index, rows) => ({ action: actionFor(row), status: row.status, code: row.code,
                support: observedSupport(actionFor(row), row, rows[index - 1]),
                ...(file === matrix && { scenario: [row.profile, row.role, row.case].join("/") }) }));
        }
        const record = ["measured", "historical"].includes(additional.get(file)?.pool) ? additional.get(file) : undefined;
        if (!(record || MEASURED_FOLDERS.some(folder => file.startsWith(folder) && fileName.test(file.slice(folder.length)))) ||
            !existsSync(new URL(file, root))) return;
        const bytes = read(file);
        requireThat(!record || sha256(bytes) === record.sha256, "changed measured recording");
        const data = JSON.parse(bytes);
        return measuredAnswers(data)?.map(({ action, status, code }, index) => ({ action, status, code,
            support: observedSupport(action, { ...data.rows[index], code }, data.rows[index - 1]) }));
    };
    return (file) => {
        if (!files.has(file)) files.set(file, load(file));
        return files.get(file);
    };
}

const startsWithOne = (prefixes) => (action) => prefixes.some(prefix => action?.startsWith(prefix));

/**
 * Replays one registered recording at a time: `replay(file)` gives its scored rows, each checked for a valid citation.
 * With `prefixes`, only the operations that start with one of them are scored.
 */
export function recordingReplay(model, prefixes) {
    const inventory = recordingInventory();
    const { records, legacy, policyFiles, settingSources, actionFor, operationIds } = inventory;
    const answers = recordedAnswers(inventory);
    const validate = checkProvenance(records, model.emulatorEvidence(), policyFiles, settingSources, answers);
    const claims = outcomeClaims((action) => JSON.parse(read("spec/model/derived/" + operationIds.get(action) + ".json")).claims,
        (file) => claimable(records, file) && answers(file) !== undefined);
    return async (file) => {
        const run = loadRecording(records.get(file), legacy), rows = [];
        const wanted = prefixes && startsWithOne(prefixes);
        for await (const row of compareRecording({ run, source: records.get(file), historical: file === matrix, actionFor, model, claims, wanted })) {
            if (wanted && !wanted(row.action)) {
                rows.push(row);
                continue;
            }
            validate(row.predicted, row.action, row.role, { modeled: row.decision === "model", recorded: row.http });
            if (row.permission) validate({ http: null, ...row.permission, code: null }, row.action, row.role);
            if (row.transport != null) validate({ source: row.transportSource, http: row.transport, code: null,
                httpSource: row.transportHttpSource, entryReceiptSource: row.transportEntryReceiptSource }, row.action, row.role,
            { modeled: row.transportModeled, recorded: row.http });
            rows.push(row);
        }
        return rows;
    };
}

/**
 * The rows of every recording, in registered order. No recording depends on another one, so threads replay them, the
 * largest first. VERIFY_MAX_WORKERS caps the threads.
 */
async function* replayAll(records, prefixes) {
    const threads = Math.min(Number(process.env.VERIFY_MAX_WORKERS) || 4, availableParallelism(), records.size);
    const queue = [...records.values()].sort((a, b) => b.calls - a.calls).map(({ cassette }) => cassette);
    const answers = new Map([...records.keys()].map(file => [file, Promise.withResolvers()]));
    const workers = Array.from({ length: threads }, () =>
        new Worker(new URL("emulator-agreement-worker.mjs", import.meta.url), { workerData: prefixes }));
    const fail = (error) => answers.forEach(({ promise, reject }) => {
        promise.catch(() => {});
        reject(error);
    });
    try {
        for (const worker of workers) {
            const next = () => queue.length && worker.postMessage(queue.shift());
            worker.on("error", fail).on("message", ({ file, rows, error }) => {
                if (error) return fail(new (error.name === "BenchmarkError" ? BenchmarkError : Error)(error.message));
                answers.get(file).resolve(rows);
                next();
            });
            next();
        }
        for (const [file, record] of records) {
            yield [record, await answers.get(file).promise];
            answers.delete(file);
        }
    } finally {
        await Promise.all(workers.map(worker => worker.terminate()));
    }
}

async function* replayOne(model, record) {
    yield [record, await recordingReplay(model)(record.cassette)];
}

async function benchmark(model, selected) {
    const { records, legacy, actionFor, deliveries, supplemental, inputSha256 } = recordingInventory();
    const evidence = model.emulatorEvidence();
    const card = scorecard();
    const visibility = {};
    const totalVisibility = {};
    const totalSamples = evidence.totals.flatMap(({ samples }) => samples);
    const incompleteTotals = evidence.totals.flatMap(({ file, unfinished }) => unfinished.map(row => ({ file, ...row })));
    requireThat(!selected || records.has(selected), "expected a registered recording path");
    for await (const [record, rows] of selected ? replayOne(model, records.get(selected)) : replayAll(records)) {
        const counter = card.recording(record);
        const timed = ["testkit-timing", "testkit-totals"].includes(record.feature) && loadRecording(record, legacy);
        const times = record.feature === "testkit-timing" ? await visibilityTrial(model, timed, actionFor) : undefined;
        if (times) recordVisibility(visibility, times);
        const durations = record.feature === "testkit-totals" ? await totalVisibilityTrial(timed, totalSamples) : undefined;
        if (durations) recordTotalVisibility(totalVisibility, durations);
        for (const row of rows) {
            if (selected) console.log(JSON.stringify({ ...row, visibility: times?.get(row.index),
                totalVisibility: durations?.get(row.index) }));
            counter.append(row);
        }
        counter.finish();
    }
    const visibilitySources = evidence.timing.map(({ file }) => file);
    const report = { schemaVersion: 1, inputSha256, modelSources: evidence.sources.length, supplemental, visibility,
        tagDelivery: await compareTagDelivery(model, deliveries[tagDelivery]),
        timeEntryDelivery: await compareTimeEntryDelivery(await import("../testkit/addon.mjs"), deliveries[timeEntryDelivery]),
        ...(visibilitySources.length && { visibilitySources }),
        ...(incompleteTotals.length && { incompleteTotals }),
        ...(totalSamples.length && { totalVisibility, totalSources: evidence.totals.map(({ file }) => file) }), ...card.result };
    return { report, rowsOf: card.rowsOf };
}

/**
 * For the edit loop: replays only the recordings that hold an operation with one of these prefixes ("timeOff.,holidays.")
 * and prints how these operations agree. It compares nothing with the budget. --check does that.
 */
async function printOnly(prefixes) {
    const { records, legacy, actionFor } = recordingInventory();
    const wanted = startsWithOne(prefixes);
    const chosen = new Map([...records].filter(([, record]) => loadRecording(record, legacy).rows.some(row => wanted(actionFor(row)))));
    requireThat(chosen.size, "no recording holds an operation that starts with " + prefixes.join(" or "));
    const card = scorecard(), unscored = {};
    for await (const [record, rows] of replayAll(chosen, prefixes)) {
        const counter = card.recording(record);
        for (const row of rows) {
            counter.append(row);
            if (!wanted(row.action)) continue;
            for (const metric of metrics) if (typeof row.results[metric] === "string") {
                const name = metric + " " + row.results[metric];
                const entry = (unscored[row.action] ??= {})[name] ??= { count: 0, example: record.cassette + "#rows/" + row.index };
                entry.count++;
            }
        }
        counter.finish();
    }
    for (const [action, group] of Object.entries(card.result.byAction).filter(([action]) => wanted(action)).sort()) {
        console.log(action + ": " + group.rows + " rows; " + metrics.map(key => key + " " + agreement(group[key])).join(", "));
        for (const [name, { count, example }] of Object.entries(unscored[action] ?? {}).sort()) {
            console.log("    not scored: " + name + " " + count + ", example " + example);
        }
    }
    const groups = card.result.disagreements.filter(({ action }) => wanted(action));
    for (const group of groups) console.log("disagreement " + JSON.stringify(group));
    console.log(countLabel(chosen.size, "recording") + ", " + countLabel(groups.length, "disagreement group") + ".");
}

const rate = (numerator, denominator) => !denominator ? "—" :
    numerator.toLocaleString("en-US") + "/" + denominator.toLocaleString("en-US") +
    " (" + (100 * numerator / denominator).toFixed(2) + "%)";
const agreement = ({ matched, compared }) => rate(matched, compared);
const countLabel = (n, name, suffix = "s") => n.toLocaleString("en-US") + " " + name + (n === 1 ? "" : suffix);
const rowLink = (reference) => {
    const [file, index] = reference.split("#rows/");
    return "[Row " + index + "](../" + file + ")";
};
const captureLinks = (files) => files.map((file, i) => "[capture " + (i + 1) + "](../" + file + ")");
const first = "<!-- emulator-agreement:start -->";
const last = "<!-- emulator-agreement:end -->";
const missingHttp = {
    "no-prior-workspace-snapshot": "No earlier workspace read",
    "no-historical-rule": "Historical case without a measured outcome",
    "missing-or-conflicting-request-facts": "Missing or contradictory request facts",
    "actor-not-established": "Caller that no row identifies",
    "transport-abstained": "The emulator gives no answer",
    "unrecorded-state": "Currency, roster, client, expense or template that no earlier row shows",
    "synthetic-transport": "The emulator's answer is inferred, not recorded",
    "uncited-answer": "The emulator's answer equals the recorded one, but no other row shows it to this role",
    "request-body-withheld": "Request body that the recorder withheld",
    "expense-form-redacted": "Expense form that the recorder redacted",
    "prerequisite-missing": "Missing prerequisite",
    "no-response": "No HTTP reply",
};
const decisionKinds = {
    recorded: "A recorded decision covers the request, its settings and its target",
    model: "The behaviour model decides from the replayed state (`decisions: \"model\"`)",
};
const transientKinds = {
    "transient-visibility": "400/501 or 404 on an object created earlier in the run",
    "transient-service": "Server error, or 404 from a collection",
    "other-retry": "Other refusal that the same request later passed",
    unexplained: "No proven retry",
};

export function updateDocumentation(text, { totals, decisions, cohorts, supplemental, holdoutProfiles, byAction = {}, omitted, visibility = {},
    visibilitySources = [], totalVisibility = {}, totalSources = [], incompleteTotals = [], disagreements = [], transient, reportFields, tagDelivery, timeEntryDelivery }) {
    const start = text.indexOf(first), end = text.indexOf(last);
    requireThat(start >= 0 && end > start && start === text.lastIndexOf(first) && end === text.lastIndexOf(last),
        "missing agreement table markers");
    const pools = Object.entries({ ...partitions, totals: "**All rows**" })
        .map(([key, label]) => [label, key === "totals" ? totals : cohorts[key]])
        .filter(([, g]) => g.rows);
    const table = [first, "",
        "| Recording pool | Rows | HTTP coverage | Exact HTTP | Support or restriction | Numeric error code |",
        "|---|---:|---:|---:|---:|---:|"];
    for (const [label, g] of pools) {
        table.push("| " + [label, g.rows.toLocaleString("en-US"), rate(g.http.compared, g.rows), agreement(g.http),
            agreement(g.support), agreement(g.code)].join(" | ") + " |");
    }
    const unknown = totals.responses - totals.http.compared;
    table.push("", "Across all rows, the model matched HTTP on **" + rate(totals.http.matched, totals.rows) +
        "**. Support was comparable on " + rate(totals.support.compared, totals.rows) + ".",
        "", "Of " + totals.responses.toLocaleString("en-US") + " recorded HTTP replies, " +
        unknown.toLocaleString("en-US") + " had no HTTP prediction. A further " +
        countLabel(totals.rows - totals.responses, "row") + " had no reply or a missing prerequisite.");
    if (decisions) {
        table.push("", "| What decided the HTTP status | Exact HTTP |", "|---|---:|",
            ...Object.entries(decisionKinds).map(([name, label]) => "| " + label + " | " + agreement(decisions[name]) + " |"));
    }
    if (Object.keys(omitted.http).length) {
        table.push("", "The table includes every unscored HTTP row. It identifies one gap per request. More evidence may still be needed after that gap is filled.", "",
            "| Missing evidence or response | Rows | Example |",
            "|---|---:|---|");
        for (const [reason, { count, example }] of Object.entries(omitted.http).sort((a, b) => b[1].count - a[1].count)) {
            table.push("| " + [missingHttp[reason] ?? reason, count.toLocaleString("en-US"),
                rowLink(example)].join(" | ") + " |");
        }
    }
    const misses = (key) => totals[key].compared - totals[key].matched;
    if (metrics.some(misses)) table.push("", "Disagreements affected " + countLabel(misses("http"), "HTTP prediction") +
        ", " + countLabel(misses("support"), "support outcome") + ", " + countLabel(misses("code"), "numeric code") +
        ", " + countLabel(misses("transport"), "in-memory fetch", "es") + " and " +
        countLabel(misses("fields"), reportFields ? "response projection" : "write projection") +
        ". A row can differ in more than one comparison.");
    if (transient && misses("http")) {
        const proven = misses("http") - transient.unexplained.length;
        table.push("", "Of the " + countLabel(misses("http"), "HTTP difference") + ", " + proven +
            " had a proven retry: the same caller sent the identical request again in the same recording, received a 2xx reply, " +
            "and no other write reached the object in between. These rows still count as differences above.", "",
            "| HTTP difference | Rows | Example |", "|---|---:|---|");
        for (const [kind, label] of Object.entries(transientKinds)) {
            const [sample] = transient[kind];
            if (!sample) continue;
            table.push("| " + [label, transient[kind].length, rowLink(sample.row)].join(" | ") + " |");
        }
    }
    if (disagreements.length) {
        table.push("", "Each line groups requests that differed in the same way. The example links to the recording and gives its zero-based row number.", "",
            "| Action | Rows | Live HTTP | Model HTTP | Fetch HTTP | Differences | Example |",
            "|---|---:|---:|---:|---:|---|---|");
        for (const { action, count, observed, predicted, transport, metrics, fields, example } of disagreements) {
            const details = metrics.map(key => key === "fields" ? fields.map(k => "`" + k + "`").join(", ") : key);
            table.push("| " + ["`" + action + "`", count, observed, predicted ?? "—", transport ?? "—",
                details.join(", "), rowLink(example)].join(" | ") + " |");
        }
    }
    table.push("",
        "| In-memory fetch | HTTP coverage | Exact HTTP | " + (reportFields ? "Response fields" : "Write response fields") + " |",
        "|---|---:|---:|---:|");
    for (const [label, g] of pools) {
        table.push("| " + [label, rate(g.transport.compared, g.rows), agreement(g.transport), agreement(g.fields)]
            .join(" | ") + " |");
    }
    if (reportFields) {
        table.push("", "The response comparisons above include these report checks. Weekly reports come from the " +
            "one-minute controls. Summary and detailed reports also include reports computed from local entries.", "",
            "| Report response fields | Summary | Detailed | Weekly |", "|---|---:|---:|---:|");
        for (const [key, label] of Object.entries(partitions)) {
            const group = reportFields[key];
            if (!group) continue;
            const scores = ["reports.summary", "reports.detailed", "reports.weekly"].map(action =>
                group[action] ? agreement(group[action]) : "—");
            table.push("| " + [label, ...scores].join(" | ") + " |");
        }
    }
    if (Object.keys(holdoutProfiles).length) {
        table.push("", "| Validation profile | Files | Rows | HTTP coverage | Exact HTTP | Support or restriction |",
            "|---|---:|---:|---:|---:|---:|");
        for (const [label, g] of Object.entries(holdoutProfiles).sort()) {
            table.push("| " + [label, g.files, g.rows, rate(g.http.compared, g.rows), agreement(g.http),
                agreement(g.support)].join(" | ") + " |");
        }
    }
    const operations = Object.entries(byAction).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    if (operations.length) {
        table.push("", "<details>", "<summary>Agreement by SDK operation (" + operations.length + " recorded)</summary>",
            "", "Coverage counts predictions against every recorded attempt for that operation. " +
            "Agreement counts matches among comparable results. A dash means there was no comparison.", "",
            "| Operation | Rows | HTTP coverage | Exact HTTP | Support or restriction | Fetch coverage | Exact fetch HTTP | Response fields |",
            "|---|---:|---:|---:|---:|---:|---:|---:|");
        for (const [action, g] of operations) {
            table.push("| " + ["`" + action + "`", g.rows.toLocaleString("en-US"), rate(g.http.compared, g.rows),
                agreement(g.http), agreement(g.support), rate(g.transport.compared, g.rows),
                agreement(g.transport), agreement(g.fields)].join(" | ") + " |");
        }
        table.push("", "</details>");
    }
    if (Object.keys(visibility).length) {
        const links = captureLinks(visibilitySources);
        const source = links.length ? " using " + links.join(", ") : "";
        const actors = Object.keys(visibility).some(key => key.startsWith("timeEntries/"));
        table.push("", "The visibility trial compares each simulated read at dispatch and receipt" + source + ". " +
            "The table shows how often either endpoint agreed with the recorded visibility." +
            (actors ? " The owner read every entry. Each writer has a separate calibration series in the four-role run." : ""), "",
            "| " + (actors ? "Resource and writer" : "Resource") +
                " | Creates | Reads | Live misses | First successful reply after POST | Default | Calibrated upper bound |",
            "|---|---:|---:|---:|---:|---:|---:|");
        for (const [name, g] of Object.entries(visibility).sort()) {
            const label = actors && name === "timeEntries" ? "timeEntries (original owner run)" : name.replace("/", " / ");
            table.push("| " + [label, g.creates, g.reads, g.misses, g.firstReceiptMinMs + "–" + g.firstReceiptMaxMs + " ms",
                rate(g.immediate.compatible, g.immediate.compared),
                rate(g.upperBound.compatible, g.upperBound.compared)].join(" | ") + " |");
        }
        const samples = Object.values(visibility);
        const firstReads = samples.every((g) => g.misses === 0) ?
            "Every first GET succeeded, so each lower bound is zero. " :
            "The last missed GET's dispatch gives a lower bound of elapsed time since POST receipt. " +
            "A first-attempt success has a zero lower bound. ";
        table.push("", firstReads + "The upper bounds include client pacing and network time. " +
            "Each recording starts a fresh emulator at the first delay in each calibration series. " +
            "Its synthetic misses do not estimate how often the live service will miss.");
    }
    if (Object.keys(totalVisibility).length) {
        const links = captureLinks(totalSources);
        table.push("", "The [aggregate trial](../scripts/emulator-agreement-timing.mjs) replays accepted one-minute writes " +
            "from " + links.join(", ") + " into the entry store. It checks the **exact duration** at either end of each " +
            "GET interval. An unchanged task after a project-only write provides no timing sample. Each linked " +
            "entry affects both totals, so the same write appears under two resources.", "",
            "| Total | Entry | Write | Writes | Reads | Stale | First current reply | Default | Calibrated upper bound |",
            "|---|---|---|---:|---:|---:|---:|---:|---:|");
        for (const [key, group] of Object.entries(totalVisibility).sort()) {
            const [resource, operation, scope] = key.split("/");
            table.push("| " + [resource, scope === "linked" ? "Task" : "Project only",
                operation === "create" ? "POST" : "DELETE", group.writes, group.reads, group.stale,
                group.minMs + "–" + group.maxMs + " ms", rate(group.immediate.compatible, group.immediate.compared),
                rate(group.upperBound.compatible, group.upperBound.compared)].join(" | ") + " |");
        }
        table.push("", "This is a calibration check on the same observations used for the delay series. " +
            "It scores duration reads separately from permissions, HTTP status and the write response.");
    }
    for (const { file, misses, resource, lowerBoundMs } of incompleteTotals) {
        table.push("", "After one linked minute was saved, the [recorded " + resource + " reads](../" + file +
            ") returned zero on all " + misses.length + " attempts. The last GET started " + lowerBoundMs +
            " ms after the write response. The saved entry was still present. This gives no upper bound on the delay. " +
            "Neither the write nor the subsequent zero after deletion supplies a calibration for this resource.");
    }
    if (tagDelivery) {
        const differences = Object.entries(tagDelivery.checks).filter(([, pass]) => !pass).map(([field]) => field);
        table.push("", "The separate [NEW_TAG delivery](../" + tagDelivery.file + ") matched **" +
            (tagDelivery.matched ? "1/1" : "0/1") + "** recorded deliveries. The local receiver checks the header names, " +
            "event, content type, action URL, token relationship, presence of an idempotency key and the new tag’s fields. " +
            "It excludes the constructed examples and does not add deliveries to the HTTP denominator." +
            (differences.length ? " Differences were found in " + differences.join(", ") + "." : ""));
    }
    if (timeEntryDelivery) {
        const { headers, payload, nested } = timeEntryDelivery.differences;
        const listed = (label, keys) => keys.length ? " " + label + ": " + keys.join(", ") + "." : "";
        table.push("", "The [NEW_TIME_ENTRY delivery](../" + timeEntryDelivery.file + ") matched **" +
            (timeEntryDelivery.matched ? "1/1" : "0/1") + "** recorded deliveries. An add-on receiver checks the header names, " +
            "event, content type, fields at every depth where both bodies hold a value, and the new entry’s identity." +
            listed("Extra headers", headers.extra) + listed("Missing headers", headers.missing) +
            listed("Extra fields", payload.extra) + listed("Missing fields", payload.missing) +
            listed("Extra nested fields", nested.extra) + listed("Missing nested fields", nested.missing) +
            listed("Nested fields of another type", nested.types) +
            (headers.extra.length || headers.missing.length ? " The header difference stays open: no add-on delivery's " +
                "headers have been recorded ([webhook facts](api-behavior.md#webhooks))." : ""));
    }
    table.push("", "The older manifest lists " + supplemental.manifest.records["live-success"] +
        " successful operations. Its campaign receipt summarizes the same work and counts " +
        supplemental.campaign.deferred + " deferred probe failures. The differential receipt lists " +
        supplemental.differential.checked + " checked and " + supplemental.differential.skipped +
        " skipped operations. The repository also contains " + supplemental.fixtures.length +
        " golden fixtures and " + supplemental.replayExamples.length + " replay examples.", "", last);
    return text.slice(0, start) + table.join("\n") + text.slice(end + last.length);
}

export function renderJson({ recordings, ...overview }) {
    return JSON.stringify(overview, null, 2).slice(0, -2) + ',\n  "recordings": [\n' +
        recordings.map(row => "    " + JSON.stringify(row)).join(",\n") + "\n  ]\n}\n";
}

export function checkFiles(expected, contents) {
    requireThat(expected.every(([file, value]) => contents(file) === value),
        "stale emulator report. Run node scripts/emulator-agreement.mjs --write");
}

/**
 * The counts that the budget limits, by name. They come from the report's own totals, disagreement groups and omitted rows.
 * The rows that the emulator does not answer are not here, because no recording limits them: agreement-abstained.json has them.
 */
export function budgetCounts({ totals, disagreements, omitted }) {
    return Object.fromEntries([
        ...metrics.map(key => ["mismatches." + key, totals[key].compared - totals[key].matched]),
        ["disagreements", disagreements.length],
        ...metrics.flatMap(key => Object.entries(omitted[key]).filter(([reason]) => reason !== abstention).map(([reason, { count }]) => ["omitted." + key + "." + reason, count])),
    ]);
}

/**
 * The budget that `--write` saves: an entry falls to a lower count and never rises. A count without an entry gets zero. The
 * reason tells why rows like these exist, not how many, so it stays until the count is zero.
 */
export function lowerBudget(budget, counts) {
    return Object.fromEntries(Object.entries(counts).map(([name, count]) => {
        const { allowed = 0, reason } = budget[name] ?? {}, lowered = Math.min(count, allowed);
        return [name, { allowed: lowered, ...(lowered > 0 && { reason }) }];
    }));
}

export function checkBudget(budget, counts) {
    const over = [];
    for (const [name, count] of Object.entries(counts)) {
        const { allowed = 0, reason } = budget[name] ?? {};
        requireThat(Number.isSafeInteger(allowed) && allowed >= 0, "invalid budget entry " + name);
        requireThat(allowed === 0 || (typeof reason === "string" && reason.trim() !== ""), "budget entry " + name +
            " allows " + allowed + " without a reason. Write in " + budgetFile + " why the count cannot be zero.");
        if (count > allowed) over.push(name + " is " + count + ", the budget allows " + allowed);
    }
    requireThat(!over.length, "emulator agreement is worse than its budget: " + over.join("; ") +
        ". Correct the emulator. If the rise is intended, raise \"allowed\" by hand in " + budgetFile +
        " and let its \"reason\" say why the rows cannot count.");
}

export const renderBudget = (budget) => "{\n" + Object.entries(budget)
    .map(([name, entry]) => "  " + JSON.stringify(name) + ": " + JSON.stringify(entry)).join(",\n") + "\n}\n";

/** The rows without an answer of the emulator, as `[operation, metric, count, listed count, example]`. */
const openAnswers = (open, abstained) => Object.entries(abstained).flatMap(([action, { example, ...counts }]) =>
    Object.entries(counts).map(([metric, count]) => [action, metric, count, open[action]?.[metric] ?? 0, example]));

/** agreement-abstained.json as `--write` saves it: a count falls and never rises, and an operation leaves when all are answered. */
export function lowerAbstained(open, abstained) {
    const lowered = {};
    for (const [action, metric, count, listed] of openAnswers(open, abstained)) {
        if (listed) (lowered[action] ??= {})[metric] = Math.min(count, listed);
    }
    return Object.fromEntries(Object.entries(lowered).sort(([a], [b]) => a < b ? -1 : 1));
}

export function checkAbstained(open, abstained) {
    requireThat(Object.values(open).every(counts => Object.values(counts).every(count => Number.isSafeInteger(count) && count > 0)),
        "invalid count in " + abstainedFile);
    const over = openAnswers(open, abstained).filter(([, , count, listed]) => count > listed);
    requireThat(!over.length, "the emulator does not answer requests that " + abstainedFile + " does not list: " +
        over.map(([action, metric, count, listed, example]) => action + " " + metric + " is " + count + ", listed " + listed +
            " (example " + example + ")").join("; ") + ". Correct the emulator. If new rows cause the rise, raise the count by hand.");
}

export const renderAbstained = (open) => Object.keys(open).length ? "{\n" + Object.entries(open)
    .map(([action, counts]) => "  " + JSON.stringify(action) + ": " + JSON.stringify(counts)).join(",\n") + "\n}\n" : "{}\n";

/** What identifies a disagreement group: its own keys, without its count and its example. */
const groupKeys = ["action", "metrics", "observed", "predicted", "transport", "fields"];
const groupOf = (item) => Object.fromEntries(groupKeys.filter(key => Object.hasOwn(item ?? {}, key)).map(key => [key, item[key]]));
const sameGroup = (match) => {
    const wanted = JSON.stringify(groupOf(match));
    return (group) => JSON.stringify(groupOf(group)) === wanted;
};

/**
 * The disagreement groups without a reason. `files` maps each file of agreement-reasons/ to its content: arrays of
 * `{ match, reason, evidence }`. A reason must name a group that exists, and its evidence must be a row of that group,
 * where the emulator and the recording differ: `rowsOf` maps each group to its rows.
 */
export function unexplainedGroups(disagreements, files, rowsOf) {
    const problems = [], explained = new Set();
    for (const [file, entries] of Object.entries(files)) {
        requireThat(Array.isArray(entries), file + " must hold an array of reasons");
        for (const [index, { match, reason, evidence, ...rest } = {}] of entries.entries()) {
            const at = file + " entry " + index;
            const group = disagreements.find(sameGroup(match));
            if (!group || Object.keys(rest).length || Object.keys(match).some(key => !groupKeys.includes(key))) {
                problems.push(at + " matches no disagreement group");
            } else if (explained.has(group)) problems.push(at + " repeats the reason of another entry");
            else if (typeof reason !== "string" || !reason.trim()) problems.push(at + " has no reason");
            else if (!rowsOf.get(group)?.has(evidence)) {
                problems.push(at + " cites no row of its group of " + group.action + ", for example " + group.example);
            }
            explained.add(group);
        }
    }
    requireThat(!problems.length, "invalid disagreement reasons: " + problems.join("; "));
    return disagreements.filter(group => !explained.has(group));
}

/** open.json as `--write` saves it: a group leaves when it has a reason or is gone, and none enters. */
export const lowerOpen = (open, unexplained) => open.filter(match => unexplained.some(sameGroup(match)));

export function checkReasons(unexplained, open) {
    const silent = unexplained.filter(group => !open.some(match => sameGroup(match)(group)));
    requireThat(!silent.length, "disagreement without a reason: " + silent.map(group =>
        JSON.stringify(groupOf(group)) + " (" + group.count + " rows, example " + group.example + ")").join("; ") +
        ". Correct the emulator, or write why the recording cannot decide the answer in " + reasonsFolder + "<domain>.json.");
}

const renderOpen = (open) => open.length ? "[\n" + open.map(match => "  " + JSON.stringify(match)).join(",\n") + "\n]\n" : "[]\n";

/** `replay` gives the report and the rows of its disagreement groups. */
export async function main(args, replay = benchmark) {
    const [mode = "--check", selected] = args;
    requireThat((["--write", "--check"].includes(mode) && args.length <= 1) ||
        (["--details", "--only"].includes(mode) && selected && args.length === 2),
    "use --check, --write, --details <recording> or --only <operation prefix>[,<prefix>]");
    if (mode === "--only") return printOnly(selected.split(",").filter(Boolean));
    const { report: result, rowsOf } = await replay(await import("../testkit/emulator.mjs"), selected);
    if (selected) return;
    for (const file of [budgetFile, abstainedFile]) requireThat(existsSync(new URL(file, root)), "missing " + file);
    const unanswered = JSON.parse(read(abstainedFile));
    const budget = JSON.parse(read(budgetFile)), counts = budgetCounts(result);
    const { [openFile]: open, ...reasons } = Object.fromEntries(list(reasonsFolder)
        .map(name => [reasonsFolder + name, JSON.parse(read(reasonsFolder + name))]));
    const unexplained = unexplainedGroups(result.disagreements, reasons, rowsOf);
    const expected = [[output, renderJson(result)], [docs, updateDocumentation(read(docs).toString(), result)],
        [budgetFile, renderBudget(lowerBudget(budget, counts))], [openFile, renderOpen(lowerOpen(open, unexplained))],
        [abstainedFile, renderAbstained(lowerAbstained(unanswered, result.abstained))]];
    if (mode === "--write") {
        for (const [file, text] of expected) writeFileSync(new URL(file, root), text);
    }
    checkBudget(budget, counts);
    checkReasons(unexplained, open);
    checkAbstained(unanswered, result.abstained);
    if (mode === "--check") checkFiles(expected, file => existsSync(new URL(file, root)) && read(file).toString());
    console.log("Emulator agreement across " + result.totals.rows + " rows. Exact HTTP " +
        agreement(result.totals.http) + ". Support " + agreement(result.totals.support) + ".");
    const silent = result.omitted.transport[abstention]?.count;
    if (silent) console.log("Open requests, without an answer of the emulator (" + abstainedFile + "): " + silent + " in " +
        countLabel(Object.keys(result.abstained).length, "operation") + ".");
    if (open.length) console.log("Open disagreement groups, without a reason yet (" + openFile + "): " + open.length + ".");
}

if (isMainThread && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await main(process.argv.slice(2));
    } catch (error) {
        // The place of an unexpected error, and not its message: a parser's message can quote a withheld recording.
        const place = /^\s+at .*$/m.exec(error.stack ?? "")?.[0].trim() ?? "";
        console.error(error instanceof BenchmarkError ? error.message :
            `emulator agreement could not be evaluated: ${error.name} ${place}`);
        process.exitCode = 1;
    }
}
