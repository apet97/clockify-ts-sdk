import { projectEvidence } from "../../testkit/cassettes.mjs";
import { workspaceProjection } from "../live/capability-workspace.mjs";

const binary = new Set(["downloadExpenseReceipt", "exportInvoice"]);
const kinds = new Set(["observed", "synthetic", "unknown"]);
const type = value => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

export function shapeDifference(expected, actual) {
    if (type(expected) !== type(actual)) return "type";
    if (Array.isArray(expected)) {
        if (expected.length !== actual.length) return "array-length";
        for (let i = 0; i < expected.length; i++) {
            const difference = shapeDifference(expected[i], actual[i]);
            if (difference) return difference;
        }
    } else if (expected !== null && typeof expected === "object") {
        for (const key of Object.keys(expected)) {
            if (!Object.hasOwn(actual, key)) return "missing-key";
            const difference = shapeDifference(expected[key], actual[key]);
            if (difference) return difference;
        }
        if (Object.keys(expected).length !== Object.keys(actual).length) return "extra-key";
    }
}

export function keyCount(value) {
    if (!value || typeof value !== "object") return 0;
    let count = Array.isArray(value) ? 0 : Object.keys(value).length;
    for (const child of Object.values(value)) count += keyCount(child);
    return count;
}

// The retained field vocabulary comes from the recorder, never the expected reply.
export function projectedReply(data, status, { reports = false, fullWorkspace = false } = {}) {
    const { clean } = projectEvidence("000000000000000000000001", { reports });
    let body;
    if (status >= 200 && status < 300) {
        body = clean(data);
        if (fullWorkspace && data?.workspaceSettings?.forceProjects !== undefined) {
            body.workspaceSettings = workspaceProjection(data.workspaceSettings, clean);
        }
    } else if (typeof data?.code === "number") {
        body = { code: data.code };
    } else {
        body = null;
    }
    return { body, dropped: keyCount(data) - keyCount(body) };
}

export function compare(row, reply, mode) {
    if (reply && !kinds.has(reply.provenance)) throw new Error("Invalid emulator provenance.");
    const provenance = reply?.provenance ?? "none";
    const status = row.status == null ? "no-http" : !reply ? "missing-dispatch" :
        reply.status === row.status ? "same" : "different";
    let shape;
    if (row.status == null) shape = "no-http";
    else if (row.status === 204) shape = !reply ? "unavailable" : reply.empty ? "same" : "nonempty";
    else if (row.response == null) {
        shape = binary.has(row.operationId) && row.status >= 200 && row.status < 300 ? "binary" : "status-only";
    } else if (reply?.withheld && row.status >= 200 && row.status < 300) shape = "body-written-by-probe";
    else shape = reply ? shapeDifference(row.response, reply.body) ?? "same" : "unavailable";

    if (reply?.invalidList && row.response != null) shape = "type";
    if (shape === "same" && type(row.response) === "object" && Object.hasOwn(row.response, "length") &&
        typeof row.response.length === "number" &&
        row.response.length !== reply.body.length) shape = "array-length";

    let reason;
    if (!reply) reason = "missing-dispatch";
    else if (reply.unsupported) reason = "context-not-representable";
    else if (provenance === "unknown") reason = "unknown";
    else if (status === "different") reason = "status";
    else if (shape !== "same") reason = shape;

    const code = row.code ?? row.response?.code;
    const fields = { status, shape, provenance, dropped: reply?.dropped ?? 0,
        codeDiffers: Number(typeof code === "number" && code !== reply?.body?.code),
        lastPageDiffers: Number(typeof row.lastPage === "boolean" && row.lastPage !== reply?.lastPage) };
    if (row.status == null) return { ...fields, result: "not-comparable", reason: "no-http" };
    if (reason === "binary" || reason === "status-only" || reason === "body-written-by-probe") return { ...fields, result: "not-comparable", reason };
    if (!reason && mode?.uncited) {
        return { ...fields, result:"not-comparable", reason:"request-rewritten-by-probe" };
    }
    // The recorder derived the caller's settings and plan from this very reply.
    if (!reason && row.operationId === "getWorkspaceInfo" && row.role === "owner") {
        return { ...fields, result: "not-comparable", reason: "context-from-own-reply" };
    }
    return reason ? { ...fields, result: "mismatched", reason } : { ...fields, result: "matched", reason: "same" };
}
