import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const EFFECTS = new Set(["read", "create", "update", "delete", "action"]);

/**
 * Reads, for each operation, the declared effect and the repeat claims that the generated
 * transport's repeatClass needs (AM-4). Unknown claims and claims inferred from the HTTP method
 * carry no evidence and are left out. So is a "safe" observation whose repeat did not answer 2xx:
 * repeating a failed call says nothing about repeating a successful write (the recorder already
 * requires the first send to be 2xx). The transport makes the decision. This only copies facts.
 */
export function loadRepeatFacts(modelDir) {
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
            .filter((claim) => claim.label !== "observed" || claim.value?.repeat !== "safe" || answered2xx(claim))
            .map((claim) => evidence(claim, byId))
            .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        facts.set(operation.operationId, {
            method: operation.official?.method,
            ...(effect === undefined ? {} : { effect }),
            ...(repeatEvidence.length === 0 ? {} : { repeatEvidence }),
        });
    }
    return facts;
}

function evidence(claim, byId) {
    const repeat = claim.value?.repeat === "safe" ? "safe" : "unsafe";
    const tokenType = claim.context?.tokenType;
    const from = claim.label === "inferred"
        ? (claim.derivedFrom ?? []).map((id) => byId.get(id))
            .map((source) => source?.label === "observed" && (source.value?.repeat !== "safe" || answered2xx(source)) ? "observed" : "other")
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

function answered2xx(claim) {
    const status = claim.value?.answer?.status;
    return Number.isInteger(status) && status >= 200 && status < 300;
}
