import { replacingUpdates } from "../lib/operation-policy.mjs";
import { BINARY_CONTENT_TYPES, COLLATOR, HTTP_METHOD_ORDER, HTTP_METHODS, JSON_CONTENT_TYPES } from "./constants.mjs";
import { deref } from "./schema.mjs";
import { refToName, tagToResource, toCamel, toPascal } from "./naming.mjs";

const HOST_TO_SERVICE = {
    "api.clockify.me": "regular",
    "reports.api.clockify.me": "reports",
    "auditlog-api.api.clockify.me": "audit",
};

/** repeatFacts: the declared effect and repeat claims per operation ID, from loadRepeatFacts. */
export function buildModel(doc, { repeatFacts } = {}) {
    const defaultServer = doc.servers?.[0]?.url;
    const operations = [];
    for (const [rawPath, pathItem] of Object.entries(doc.paths ?? {})) {
        const pathParameters = (pathItem.parameters ?? []).map((parameter) => deref(parameter, { doc }));
        for (const [method, operation] of Object.entries(pathItem)) {
            if (!HTTP_METHODS.has(method)) continue;
            const parameters = [
                ...pathParameters,
                ...(operation.parameters ?? []).map((parameter) => deref(parameter, { doc })),
            ];
            const tag = operation.tags?.[0] ?? "Default";
            const resource = operation["x-fern-sdk-group-name"] ?? tagToResource(tag);
            const methodName = operation["x-fern-sdk-method-name"] ?? toCamel(operation.operationId ?? `${method} ${rawPath}`);
            const requestBody = getRequestBody(deref(operation.requestBody, { doc }));
            const pathParams = parameters.filter((parameter) => parameter.in === "path");
            const queryParams = parameters.filter((parameter) => parameter.in === "query");
            // A required list of IDs or types must keep at least one non-blank item after request options merge.
            const requiredLists = queryParams
                .filter((parameter) => parameter.required === true && deref(parameter.schema, { doc })?.type === "array")
                .map((parameter) => parameter.name);
            const requestType = getRequestType({
                methodName,
                resource,
                requestBody,
                pathParams,
                queryParams,
            });
            const response = {
                ...getResponse(operation.responses ?? {}, doc),
                allowsEmptyBody: operation["x-clockify-empty-body-is-valid"] === true,
            };
            const createsRecord = method === "post" && /^(create|submit|duplicate)/.test(methodName) &&
                resource !== "invoiceItems" && resource !== "invoicePayments";
            const expectsId = createsRecord && !response.allowsEmptyBody &&
                deref(response.schema, { doc })?.properties?.id?.type === "string";
            const operationServer = (operation.servers ?? pathItem.servers)?.[0]?.url;
            const baseUrl = operationServer && operationServer !== defaultServer ? operationServer : undefined;
            const service = deriveService(operationServer ?? defaultServer, operation.operationId ?? methodName);
            const facts = repeatFacts?.get(operation.operationId);
            const repeat = facts?.method === method.toUpperCase() ? facts : undefined;
            operations.push({
                httpMethod: method.toUpperCase(),
                path: rawPath,
                operationId: operation.operationId ?? methodName,
                summary: operation.summary,
                description: operation.description,
                replacedBy: replacingUpdates[operation.operationId],
                tag,
                resource,
                methodName,
                pathParams,
                queryParams,
                requiredLists,
                requestBody,
                requestType,
                response,
                expectsId,
                emptyNotFoundIsAmbiguous: operation["x-clockify-empty-not-found-is-ambiguous"] === true,
                baseUrl,
                service,
                ...(repeat?.effect ? { effect: repeat.effect } : {}),
                ...(repeat?.repeatEvidence ? { repeatEvidence: repeat.repeatEvidence } : {}),
            });
        }
    }

    operations.sort(compareOperations);
    assertUniqueNames(operations);
    const resources = [...new Set(operations.map((operation) => operation.resource))].sort();
    const requestTypeNames = new Set(operations.map((operation) => operation.requestType).filter(Boolean));
    const schemas = doc.components?.schemas ?? {};

    return { doc, operations, resources, requestTypeNames, schemas };
}

function deriveService(effectiveServer, operationId) {
    const url = effectiveServer ?? "https://api.clockify.me/api/v1";
    let hostname;
    try {
        hostname = new URL(url).hostname;
    } catch {
        throw new Error(`Cannot derive service identity for "${operationId}": server URL "${url}" is not parseable.`);
    }
    const service = HOST_TO_SERVICE[hostname];
    if (!service) {
        throw new Error(
            `Cannot derive service identity for "${operationId}": host "${hostname}" is not an approved service host ` +
                `(expected one of ${Object.keys(HOST_TO_SERVICE).join(", ")}). Fix the locked upstream contract first.`,
        );
    }
    return service;
}

function assertUniqueNames(operations) {
    const byOperationId = new Map();
    const byRequestType = new Map();
    for (const operation of operations) {
        const where = `${operation.httpMethod} ${operation.path}`;
        const priorOp = byOperationId.get(operation.operationId);
        if (priorOp) throw new Error(`Duplicate operationId "${operation.operationId}": ${priorOp} and ${where}`);
        byOperationId.set(operation.operationId, where);
        if (!operation.requestType) continue;
        const priorType = byRequestType.get(operation.requestType);
        if (priorType) throw new Error(`Duplicate request-type name "${operation.requestType}": ${priorType} and ${where}`);
        byRequestType.set(operation.requestType, where);
    }
}

function compareOperations(a, b) {
    return (
        COLLATOR.compare(a.path, b.path) ||
        HTTP_METHOD_ORDER.indexOf(a.httpMethod.toLowerCase()) - HTTP_METHOD_ORDER.indexOf(b.httpMethod.toLowerCase()) ||
        COLLATOR.compare(a.tag, b.tag) ||
        COLLATOR.compare(a.operationId, b.operationId)
    );
}

export function collectDiagnostics(doc) {
    const diagnostics = [];
    visitSchema(doc.components?.schemas ?? {}, "#/components/schemas");
    visitSchema(doc.paths ?? {}, "#/paths");
    return diagnostics;

    function visitSchema(value, pointer) {
        if (Array.isArray(value)) {
            value.forEach((item, index) => visitSchema(item, `${pointer}/${index}`));
            return;
        }
        if (value == null || typeof value !== "object") return;
        if (Object.prototype.hasOwnProperty.call(value, "not")) {
            diagnostics.push({
                severity: "error",
                pointer: `${pointer}/not`,
                message: "Unsupported schema keyword: not",
            });
        }
        if (value.properties && value.additionalProperties && value.additionalProperties !== true) {
            diagnostics.push({
                severity: "error",
                pointer: `${pointer}/additionalProperties`,
                message: "Unsupported schema shape: additionalProperties schema alongside properties (index signature would be dropped)",
            });
        }
        for (const [key, child] of Object.entries(value)) visitSchema(child, `${pointer}/${escapeJsonPointer(key)}`);
    }
}

function escapeJsonPointer(value) {
    return value.replace(/~/g, "~0").replace(/\//g, "~1");
}

export function buildReceipt(model, { input, diagnostics, ok }) {
    return {
        ok,
        input,
        operationCount: model.operations.length,
        resourceCount: model.resources.length,
        operations: model.operations.map((operation) => ({
            operationId: operation.operationId,
            resource: operation.resource,
            methodName: operation.methodName,
            httpMethod: operation.httpMethod,
            path: operation.path,
            service: operation.service,
        })),
        diagnostics,
    };
}

function getRequestBody(requestBody) {
    const content = requestBody?.content;
    if (!content) return undefined;
    const contentType =
        JSON_CONTENT_TYPES.find((candidate) => content[candidate]) ??
        Object.keys(content).find((candidate) => candidate.includes("json")) ??
        Object.keys(content).find((candidate) => candidate.includes("multipart")) ??
        Object.keys(content)[0];
    if (!contentType) return undefined;
    return {
        contentType,
        schema: content[contentType]?.schema ?? {},
        required: requestBody.required === true,
        multipart: contentType.includes("multipart"),
    };
}

function getResponse(responses, doc) {
    const status = Object.keys(responses).find((code) => code.startsWith("2")) ?? "200";
    const response = deref(responses[status] ?? {}, { doc });
    const content = response.content ?? {};
    const binaryContentType = BINARY_CONTENT_TYPES.find((candidate) => content[candidate]);
    const jsonContentType =
        JSON_CONTENT_TYPES.find((candidate) => content[candidate]) ??
        Object.keys(content).find((candidate) => candidate.includes("json"));
    if (binaryContentType && jsonContentType) {
        return {
            type: "mixed",
            schema: content[jsonContentType]?.schema,
            contentType: jsonContentType,
        };
    }
    const contentType = binaryContentType ?? jsonContentType ?? Object.keys(content)[0];
    if (!contentType) return { type: "void", schema: undefined, contentType: undefined };
    if (BINARY_CONTENT_TYPES.some((candidate) => contentType.includes(candidate.split("/").at(-1)))) {
        return { type: "binary", schema: content[contentType]?.schema, contentType };
    }
    return { type: "json", schema: content[contentType]?.schema, contentType };
}

function getRequestType({ methodName, resource, requestBody, pathParams, queryParams }) {
    if (!requestBody && pathParams.length === 0 && queryParams.length === 0) return undefined;
    const refName = requestBody?.schema?.$ref ? refToName(requestBody.schema.$ref) : undefined;
    if (refName && methodName === "create") return refName;
    return `${toPascal(methodName)}${toPascal(resource)}Request`;
}
