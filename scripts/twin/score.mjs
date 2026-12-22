import { projectEvidence } from "../../testkit/cassettes.mjs";
import { workspaceProjection } from "../live/capability-workspace.mjs";

const binary = new Set(["downloadExpenseReceipt", "exportInvoice"]);
export const isBinary = id => binary.has(id);
const kinds = new Set(["observed", "synthetic", "unknown"]);
const type = value => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

// Keep the primary reason in traversal order and collect all independent
// differences. A subtree absent on one side has a single missing root.
export function shapeDifference(expected, actual, differences = []) {
    function visit(left, right, path) {
        if (type(left) !== type(right)) {
            differences.push(["type",path]);
        } else if (Array.isArray(left)) {
            if (left.length !== right.length) differences.push(["array-length",path]);
            for (let i=0; i<Math.min(left.length,right.length); i++) visit(left[i],right[i],path+"/"+i);
        } else if (left !== null && typeof left === "object") {
            const child = key => path+"/"+key.replaceAll("~","~0").replaceAll("/","~1");
            for (const key of Object.keys(left)) {
                if (!Object.hasOwn(right,key)) differences.push(["missing-key",child(key)]);
                else visit(left[key],right[key],child(key));
            }
            for (const key of Object.keys(right)) {
                if (!Object.hasOwn(left,key)) differences.push(["extra-key",child(key)]);
            }
        }
    }
    visit(expected,actual,"");
    return differences[0]?.[0];
}

export function keyCount(value) {
    if (!value || typeof value !== "object") return 0;
    let count = Array.isArray(value) ? 0 : Object.keys(value).length;
    for (const child of Object.values(value)) count += keyCount(child);
    return count;
}

// The retained field vocabulary comes from the recorder, never the expected reply.
export function projectedReply(data, status, { reports = false, testWorkspace = false, fullWorkspace = false } = {}) {
    const { clean } = projectEvidence("000000000000000000000001", { reports, testWorkspace });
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
    const differences = [];
    let shape;
    if (row.status == null) shape = "no-http";
    else if (row.status === 204) shape = !reply ? "unavailable" : reply.empty ? "same" : "nonempty";
    else if (row.response == null) {
        shape = isBinary(row.operationId) && row.status >= 200 && row.status < 300 ? "binary" : "body-not-retained";
    } else if (reply?.withheld && row.status >= 200 && row.status < 300) shape = "body-written-by-probe";
    else if (!reply) shape = "unavailable";
    else {
        // The error projection drops an object with no numeric code entirely.
        const actual = row.status >= 400 && reply.status >= 400 && typeof row.response.code === "number"
            && reply.body == null ? {} : reply.body;
        shape = shapeDifference(row.response, actual, differences) ?? "same";
    }

    if (reply?.invalidList && row.response != null) {
        shape = "type";
        differences.splice(0,differences.length,["type",""]);
    }
    if (shape === "same" && type(row.response) === "object" && Object.hasOwn(row.response, "length") &&
        typeof row.response.length === "number" &&
        row.response.length !== reply.body.length) shape = "array-length";
    if (!differences.length && (shape === "array-length" || shape === "nonempty")) differences.push([shape,""]);

    let reason;
    if (!reply) reason = "missing-dispatch";
    else if (reply.unsupported) reason = "context-not-representable";
    else if (provenance === "unknown") reason = "unknown";
    else if (status === "different") reason = "status";
    else if (shape !== "same") reason = shape;

    const code = row.code ?? row.response?.code;
    const fields = { status, shape, differences, provenance, dropped: reply?.dropped ?? 0,
        codeDiffers: Number(typeof code === "number" && code !== reply?.body?.code),
        lastPageDiffers: Number(typeof row.lastPage === "boolean" && row.lastPage !== reply?.lastPage) };
    if (row.status == null) return { ...fields, result: "not-comparable", reason: "no-http" };
    if (mode?.bodyWithheld) return { ...fields, result: "not-comparable", reason: "request-body-withheld" };
    if (reason === "binary" || reason === "body-not-retained" || reason === "body-written-by-probe") return { ...fields, result: "not-comparable", reason };
    if (!reason && mode?.uncited) {
        return { ...fields, result:"not-comparable", reason:"request-rewritten-by-probe" };
    }
    // The recorder derived the caller's settings and plan from this very reply.
    if (!reason && row.operationId === "getWorkspaceInfo" && row.role === "owner") {
        return { ...fields, result: "not-comparable", reason: "context-from-own-reply" };
    }
    return reason ? { ...fields, result: "mismatched", reason } : { ...fields, result: "matched", reason: "same" };
}
