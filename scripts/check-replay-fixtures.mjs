#!/usr/bin/env node
/**
 * Replay committed redacted golden fixtures offline.
 *
 * The gate checks pinned wire-shape arithmetic, confirms the corrected spec
 * still declares every top-level key a fixture captured, scans fixture bytes
 * for secret patterns/unredacted IDs, and trips if a future
 * an invoice-item create omits invoiceItemUnitPriceToWire, or an invoice-payment
 * create omits recoverCreatedPaymentId.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import YAML from "yaml";

const root = process.cwd();
const failures = [];

function fail(where, message) {
    failures.push(`${where}: ${message}`);
}

function readJson(relPath) {
    return JSON.parse(fs.readFileSync(path.join(root, relPath), "utf8"));
}

// Import the real wrapper helpers (TS source, via the tsx loader the Make
// target injects) so fixture replay exercises the exact SDK arithmetic.
const moneyUrl = pathToFileURL(path.join(root, "wrapper", "money.ts")).href;
const invoiceBodyUrl = pathToFileURL(path.join(root, "wrapper", "invoice-body.ts")).href;
const { invoiceItemUnitPriceFromWire, invoiceItemUnitPriceToWire } = await import(moneyUrl);
const { invoiceUpdateBodyFromExisting } = await import(invoiceBodyUrl);

function unitPriceFromWire(wire) {
    return invoiceItemUnitPriceFromWire(wire);
}

function unitPriceToWire(minor) {
    return invoiceItemUnitPriceToWire(minor);
}

function invoicePercentBody(wire) {
    return invoiceUpdateBodyFromExisting(wire);
}

// Resolve the JSON response schema the corrected spec binds to an operation's
// 200, so a fixture can be checked against the contract the SDK is generated
// from rather than only against itself. Until 2026-08-07 the bare shared-report
// GET was bound to `SharedReport`, a schema sharing no top-level key with the
// response, and nothing in this repo noticed.
const correctedSpec = YAML.parse(
    fs.readFileSync(path.join(root, "spec/corrected/clockify.corrected.openapi.yaml"), "utf8"),
);

function responseSchemaFor(operationId) {
    for (const pathItem of Object.values(correctedSpec.paths ?? {})) {
        for (const op of Object.values(pathItem ?? {})) {
            if (op?.operationId !== operationId) continue;
            const schema = op.responses?.["200"]?.content?.["application/json"]?.schema;
            const ref = schema?.$ref;
            if (!ref) return schema ?? null;
            return correctedSpec.components?.schemas?.[ref.split("/").pop()] ?? null;
        }
    }
    return null;
}

const contractPath = "docs/replay-fixtures-contract.json";
const contract = fs.existsSync(path.join(root, contractPath)) ? readJson(contractPath) : null;
const fixturesDir = contract?.fixturesDir ?? "spec/evidence/fixtures";
const fixturesAbs = path.join(root, fixturesDir);
const files = fs.readdirSync(fixturesAbs).filter((file) => file.endsWith(".json")).sort();

if (files.length === 0) fail(fixturesDir, "no committed fixtures found");
for (const required of contract?.requiredFixtures ?? []) {
    if (!fs.existsSync(path.join(root, required))) fail(required, "required fixture missing");
}

const secretPolicy = readJson("docs/secret-hygiene.json");
const secretPatterns = (secretPolicy.patterns ?? []).map((item) => ({
    id: item.id,
    re: new RegExp(item.regex),
}));
const hex24 = /\b[0-9a-f]{24}\b/gi;
const placeholderId = new RegExp(contract?.placeholderIdPattern ?? "^0{20}[0-9]{4}$|^0{21}[0-9]{3}$");

for (const file of files) {
    const rel = path.join(fixturesDir, file);
    const text = fs.readFileSync(path.join(root, rel), "utf8");
    for (const { id, re } of secretPatterns) {
        if (re.test(text)) fail(rel, `secret-hygiene pattern ${id} matched`);
    }
    for (const match of text.matchAll(hex24)) {
        if (!placeholderId.test(match[0])) fail(rel, `un-redacted 24-hex id ${match[0]}`);
    }

    let fixture;
    try {
        fixture = JSON.parse(text);
    } catch (error) {
        fail(rel, `invalid JSON: ${error.message}`);
        continue;
    }

    const assertion = fixture.assert ?? {};
    if (typeof fixture.operationId !== "string" || fixture.operationId.length === 0) {
        fail(rel, "operationId must be a non-empty string");
    }
    if (!("wire" in fixture)) fail(rel, "wire payload missing");
    if (assertion.helper === "invoiceItemUnitPriceFromWire") {
        const wire = fixture.wire;
        if (wire?.quantity !== 1 || typeof wire.unitPrice !== "number" || wire.amount !== unitPriceFromWire(wire.unitPrice)) {
            fail(rel, "quantity-one wire amount must equal its unit price in minor units");
        }
        const got = unitPriceFromWire(assertion.input);
        if (got !== assertion.expect) fail(rel, `unitPriceFromWire(${assertion.input}) = ${got}, expected ${assertion.expect}`);
        if (unitPriceToWire(got) !== assertion.input) fail(rel, `unitPrice round trip broken for ${assertion.input}`);
    }
    if (assertion.helper === "invoiceUpdateBodyFromExisting") {
        const body = invoicePercentBody(fixture.wire ?? {});
        for (const [key, expected] of Object.entries(assertion.expectPercent ?? {})) {
            if (body[key] !== expected) fail(rel, `invoice ${key} = ${body[key]}, expected ${expected}`);
        }
        if ("tax" in body || "discount" in body) fail(rel, "invoice PUT body must not carry verbatim tax/discount");
    }
    if (assertion.helper === "responseSchemaCoversWire") {
        const schema = responseSchemaFor(fixture.operationId);
        if (!schema) {
            fail(rel, `no 200 application/json schema bound to operationId ${fixture.operationId}`);
        } else {
            for (const key of Object.keys(fixture.wire ?? {})) {
                if (!(key in (schema.properties ?? {}))) {
                    fail(rel, `corrected spec's ${fixture.operationId} 200 schema does not declare \`${key}\``);
                }
            }
        }
    }
    if (Array.isArray(assertion.envelope)) {
        for (const key of assertion.envelope) {
            if (!(key in (fixture.wire ?? {}))) fail(rel, `envelope missing key ${key}`);
        }
        if (typeof assertion.count === "number" && (fixture.wire?.count ?? -1) !== assertion.count) {
            fail(rel, `envelope count ${fixture.wire?.count} != ${assertion.count}`);
        }
    }
    if (assertion.isArray === true && !Array.isArray(fixture.wire)) fail(rel, "wire must be an array");
    if (fixture.operationId === "getWorkspaceProjects" && !Array.isArray(fixture.wire)) {
        fail(rel, "getWorkspaceProjects fixture must be a bare array");
    }
    if (fixture.operationId === "getSharedReportsSharedReportId") {
        // The bare GET returns the rendered report. `SharedReport`, the
        // list/create item the spec used to bind here, has no `filters` key —
        // the saved configuration only appears nested, never at the top level.
        const filters = fixture.wire?.filters;
        if (!filters || typeof filters !== "object" || Array.isArray(filters)) {
            fail(rel, "getSharedReportsSharedReportId fixture must nest the saved configuration under filters");
        }
    }
    if (fixture.operationId === "getTimeOffRequests") {
        if (!fixture.wire || typeof fixture.wire !== "object" || Array.isArray(fixture.wire)) {
            fail(rel, "getTimeOffRequests fixture must be an envelope object");
        } else {
            if (typeof fixture.wire.count !== "number") fail(rel, "getTimeOffRequests count must be numeric");
            if (!Array.isArray(fixture.wire.requests)) fail(rel, "getTimeOffRequests requests must be an array");
        }
    }
}

function* walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* walk(abs);
        else if (entry.name.endsWith(".ts")) yield abs;
    }
}

function escapeRe(literal) {
    return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Each `sourceGrepTripwire` rule pairs a set of write ops with the helper a
// caller of those ops MUST INVOKE. The required identifier is matched in call
// position (`name(`), not anywhere in the bytes: until 2026-08-09 the item-add
// tool satisfied the guard with the words "Use invoiceItemUnitPriceToWire" in
// its own description while sending an unscaled price, and the gate stayed
// green. Triggers match case-insensitively so `invoicePayments.create` cannot
// slip past a trigger spelled `payments.create`.
const tripwires = contract?.sourceGrepTripwires;
if (!Array.isArray(tripwires) || tripwires.length === 0) {
    fail("docs/replay-fixtures-contract.json", "sourceGrepTripwires must be a non-empty array");
}
for (const tripwire of tripwires ?? []) {
    const triggerRe = new RegExp(tripwire.triggers.map(escapeRe).join("|"), "i");
    const requiredCallRe = new RegExp(`\\b${escapeRe(tripwire.requiresCall)}\\s*\\(`);
    const scanDir = path.join(root, tripwire.scanDir);
    if (!fs.existsSync(scanDir)) continue;
    for (const file of walk(scanDir)) {
        const source = fs.readFileSync(file, "utf8");
        if (triggerRe.test(source) && !requiredCallRe.test(source)) {
            fail(
                path.relative(root, file),
                `${tripwire.name}: calls a guarded write op but never calls ${tripwire.requiresCall}() — ${tripwire.reason}`,
            );
        }
    }
}

if (failures.length > 0) {
    console.error("replay-fixtures gate FAILED:");
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
}

console.log(
    `replay-fixtures gate passed (${files.length} fixtures replayed offline, hygiene + invoice-write tripwires clean).`,
);
