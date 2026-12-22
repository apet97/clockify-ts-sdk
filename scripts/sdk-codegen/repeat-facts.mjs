import { isDeepStrictEqual } from "node:util";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const EFFECTS = new Set(["read", "create", "update", "delete", "action"]);

/**
 * Reads, for each operation, the declared effect and the repeat claims that the generated
 * transport's repeatClass needs (AM-4). Unknown claims and claims inferred from the HTTP method
 * carry no evidence and are left out. A "safe" observation of a write counts only when its cited
 * recording rows prove it (provenWriteRepeat). The transport makes the decision. This only copies facts.
 */
export function loadRepeatFacts(modelDir) {
    const root = path.resolve(modelDir, "../..");
    const recordings = new Map();
    const rowsOf = (file) => {
        if (!recordings.has(file)) {
            // A cited recording that is missing stops the generator: without its rows the SDK would resend fewer writes, and no output would say so.
            const { rows } = JSON.parse(readFileSync(path.join(root, file), "utf8"));
            recordings.set(file, Array.isArray(rows) ? rows : undefined);
        }
        return recordings.get(file);
    };
    const dir = path.join(modelDir, "operations");
    const operations = readdirSync(dir).filter((name) => name.endsWith(".json")).sort()
        .map((file) => JSON.parse(readFileSync(path.join(dir, file), "utf8")));
    const byId = new Map(operations.flatMap((operation) => Object.values(operation.claims ?? {}).flat())
        .map((claim) => [claim.id, claim]));
    const facts = new Map();
    for (const operation of operations) {
        const declared = (operation.claims?.effect ?? []).find((claim) => claim.id === operation.operationId + ".effect");
        const effect = declared?.label === "unknown" ? undefined : declared?.value?.kind;
        if (effect !== undefined && !EFFECTS.has(effect)) {
            throw new Error("Unknown effect " + effect + " for " + operation.operationId);
        }
        const repeatEvidence = (operation.claims?.repeatSafe ?? [])
            .filter((claim) => claim.label === "observed" || (claim.label === "inferred" && claim.rule !== "http-method"))
            .filter((claim) => effect === "read" || claim.label !== "observed" || claim.value?.repeat !== "safe" ||
                provenWriteRepeat(claim, rowsOf))
            .map((claim) => evidence(claim, byId, rowsOf))
            .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        facts.set(operation.operationId, {
            method: operation.official?.method,
            ...(effect === undefined ? {} : { effect }),
            ...(repeatEvidence.length === 0 ? {} : { repeatEvidence }),
        });
    }
    return facts;
}

function evidence(claim, byId, rowsOf) {
    const repeat = claim.value?.repeat === "safe" ? "safe" : "unsafe";
    const tokenType = claim.context?.tokenType;
    const from = claim.label === "inferred"
        ? (claim.derivedFrom ?? []).map((id) => byId.get(id))
            .map((source) => source?.label === "observed" && (source.value?.repeat !== "safe" || provenWriteRepeat(source, rowsOf)) ? "observed" : "other")
        : [];
    return {
        repeat,
        label: claim.label,
        ...(claim.label === "inferred" ? { rule: claim.rule ?? "unknown" } : {}),
        // An inferred claim counts only when every claim it was derived from was observed.
        ...(claim.label === "inferred" ? { from: from.length > 0 && from.every((label) => label === "observed") ? "observed" : "other" } : {}),
        ...(tokenType === "apiKey" || tokenType === "addon" ? { tokenType } : {}),
    };
}

/**
 * A repeat's second answer that is a result. 401, 403, 408, 429 and 5xx are a refusal or an unknown: the repeat may not
 * have reached the handler. Any other answer counts (Clockify says "already gone" with 404, or 400 code 501
 * "doesn't belong to Workspace"); the unchanged state reads are what prove the repeat harmless.
 */
const INCONCLUSIVE = new Set([401, 403, 408, 429]);
const settledRepeat = (status) => Number.isInteger(status) && status >= 200 && status < 500 && !INCONCLUSIVE.has(status);
const PARTS = ["first", "after-first", "second", "after-second"];

/**
 * A safe repeat claim of a write counts only when its cited rows are one recorded repeat: the same request to the same
 * target sent twice, the first answered 2xx, the same state read after each send, both reads equal, and the second send
 * answered a result (settledRepeat). A claim without such rows counts for nothing.
 */
function provenWriteRepeat(claim, rowsOf) {
    const refs = (claim.evidence ?? []).filter((e) => e.kind === "recording").flatMap((e) => e.rows ?? []);
    if (refs.length !== PARTS.length) return false;
    const rows = refs.map((ref) => {
        const match = /^(.+)#rows\/(\d+)$/.exec(ref);
        return match ? rowsOf(match[1])?.[Number(match[2])] : undefined;
    });
    if (rows.some((row) => row === undefined)) return false;
    const label = /^repeat\.(.+)\.first$/.exec(rows[0].case ?? "")?.[1];
    if (!label || rows.some((row, i) => row.case !== "repeat." + label + "." + PARTS[i])) return false;
    const [first, afterFirst, second, afterSecond] = rows;
    if (first.method !== second.method || first.path !== second.path || !isDeepStrictEqual(first.request, second.request)) return false;
    if (!(first.status >= 200 && first.status < 300) || !settledRepeat(second.status)) return false;
    if (afterFirst.method !== "GET" || afterSecond.method !== "GET" || afterFirst.path !== afterSecond.path ||
        !isDeepStrictEqual(afterFirst.request, afterSecond.request)) return false;
    // Two successful answers naming different records are two records.
    if (second.status < 300 && typeof first.response?.id === "string" && typeof second.response?.id === "string" &&
        first.response.id !== second.response.id) return false;
    const state = (row) => (row.response?.absent === true ? { absent: true } : row.response);
    return isDeepStrictEqual(state(afterFirst), state(afterSecond));
}
