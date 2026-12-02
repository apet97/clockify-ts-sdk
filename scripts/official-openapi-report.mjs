import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];

export const SPEC_PATHS = {
    official: "spec/official/clockify.official.openapi.yaml",
    corrected: "spec/corrected/clockify.corrected.openapi.yaml",
};

export const OFFICIAL_OPENAPI_URL = "https://docs.clockify.me/openapi.json";

export function canonicalizePath(rawPath) {
    return String(rawPath)
        .replace(/^\/v1(?=\/)/, "")
        .replace(/\{[^}]+\}/g, "{}");
}

export function operationKey(method, rawPath) {
    return `${method.toUpperCase()} ${canonicalizePath(rawPath)}`;
}

function effectiveHost(op, pathItem, doc) {
    return (
        op?.servers?.[0]?.url ??
        op?.["x-clockify-host"] ??
        pathItem?.servers?.[0]?.url ??
        doc?.servers?.[0]?.url ??
        null
    );
}

function operationSecuritySchemes(op, doc) {
    const security = Array.isArray(op?.security) ? op.security : doc?.security;
    if (!Array.isArray(security)) return [];
    const names = new Set();
    for (const requirement of security) {
        if (requirement && typeof requirement === "object") {
            for (const name of Object.keys(requirement)) names.add(name);
        }
    }
    return [...names].sort();
}

function queryParameterNames(op, pathItem, doc) {
    const declared = [...(pathItem?.parameters ?? []), ...(op?.parameters ?? [])];
    const names = new Set();
    for (const entry of declared) {
        const param =
            typeof entry?.$ref === "string" && entry.$ref.startsWith("#/components/parameters/")
                ? doc?.components?.parameters?.[entry.$ref.split("/").pop()]
                : entry;
        if (param?.in && param.in !== "path" && param.name) names.add(param.name);
    }
    return [...names].sort();
}

function responseCodes(op) {
    if (!op?.responses || typeof op.responses !== "object") return [];
    return Object.keys(op.responses).sort();
}

export function indexOperations(doc) {
    const map = new Map();
    const paths = doc?.paths && typeof doc.paths === "object" ? doc.paths : {};
    for (const [rawPath, pathItem] of Object.entries(paths)) {
        if (!pathItem || typeof pathItem !== "object") continue;
        for (const method of HTTP_METHODS) {
            const op = pathItem[method];
            if (!op || typeof op !== "object") continue;
            const key = operationKey(method, rawPath);
            map.set(key, {
                key,
                method: method.toUpperCase(),
                rawPath,
                canonicalPath: canonicalizePath(rawPath),
                operationId: op.operationId ?? null,
                tags: Array.isArray(op.tags) ? op.tags : [],
                host: effectiveHost(op, pathItem, doc),
                security: operationSecuritySchemes(op, doc),
                hasRequestBody: Boolean(op.requestBody),
                queryParameters: queryParameterNames(op, pathItem, doc),
                responseCodes: responseCodes(op),
                liveStatus: op["x-clockify-live-status"] ?? null,
                quarantine: op["x-clockify-source-quarantine"] ?? null,
            });
        }
    }
    return map;
}

export function securitySchemeIndex(doc) {
    const schemes = doc?.components?.securitySchemes;
    if (!schemes || typeof schemes !== "object") return {};
    const out = {};
    for (const [name, scheme] of Object.entries(schemes)) {
        out[name] = {
            type: scheme?.type ?? null,
            in: scheme?.in ?? null,
            header: scheme?.name ? String(scheme.name).toLowerCase() : null,
        };
    }
    return out;
}

export function parseSpec(text, hint = "") {
    const trimmed = text.trimStart();
    if (hint.endsWith(".json") || trimmed.startsWith("{")) return JSON.parse(text);
    return YAML.parse(text);
}

export function loadSpecFile(relativeOrAbsolute) {
    const abs = path.isAbsolute(relativeOrAbsolute)
        ? relativeOrAbsolute
        : path.join(ROOT, relativeOrAbsolute);
    const text = fs.readFileSync(abs, "utf8");
    return parseSpec(text, abs);
}

export function computeDiff({ official, corrected, officialSchemes, correctedSchemes }) {
    const officialKeys = new Set(official.keys());
    const correctedKeys = new Set(corrected.keys());

    const newOfficial = [];
    const customBetter = [];
    const conflicts = [];

    for (const key of officialKeys) {
        if (!correctedKeys.has(key)) newOfficial.push(official.get(key));
    }
    for (const key of correctedKeys) {
        const cor = corrected.get(key);
        if (!officialKeys.has(key)) {
            customBetter.push(cor);
        }
    }

    const droppedParameters = [];
    for (const key of officialKeys) {
        if (!correctedKeys.has(key)) continue;
        const off = official.get(key);
        const cor = corrected.get(key);
        const dropped = off.queryParameters.filter((name) => !cor.queryParameters.includes(name));
        if (dropped.length > 0) droppedParameters.push({ key, off, cor, dropped });
        const reasons = [];
        const offCodes = off.responseCodes.join(",");
        const corCodes = cor.responseCodes.join(",");
        if (offCodes !== corCodes && offCodes && corCodes) {
            reasons.push(`response codes official[${offCodes}] vs custom[${corCodes}]`);
        }
        if (off.hasRequestBody !== cor.hasRequestBody) {
            reasons.push(`requestBody official=${off.hasRequestBody} vs custom=${cor.hasRequestBody}`);
        }
        if (reasons.length > 0) conflicts.push({ key, off, cor, reasons });
    }

    const authNotes = [];
    for (const [name, scheme] of Object.entries(officialSchemes)) {
        const correctedMatch = Object.entries(correctedSchemes).find(
            ([, c]) => c.header && scheme.header && c.header === scheme.header,
        );
        if (!correctedMatch) {
            authNotes.push(
                `official scheme ${name} (${scheme.in}:${scheme.header}) has no header-equivalent in custom`,
            );
        }
    }

    const hostNotes = [];
    const correctedHosts = new Set([...corrected.values()].map((o) => o.host).filter(Boolean));
    for (const host of correctedHosts) {
        const inOfficial = [...official.values()].some((o) => o.host && o.host.includes(hostKeyword(host)));
        if (!inOfficial && /reports|auditlog/i.test(host)) {
            hostNotes.push(`custom routes ${host} (host override present only in custom)`);
        }
    }

    return {
        summary: {
            officialOps: official.size,
            correctedOps: corrected.size,
            common: officialKeys.size - newOfficial.length,
            newOfficial: newOfficial.length,
            customBetter: customBetter.length,
            conflicts: conflicts.length,
            droppedParameters: droppedParameters.length,
        },
        newOfficial: sortOps(newOfficial),
        customBetter: sortOps(customBetter),
        conflicts: conflicts.sort((a, b) => a.key.localeCompare(b.key)),
        droppedParameters: droppedParameters.sort((a, b) => a.key.localeCompare(b.key)),
        authNotes: authNotes.sort(),
        hostNotes: hostNotes.sort(),
    };
}

function hostKeyword(url) {
    const match = url.match(/https?:\/\/([^/]+)/);
    return match ? match[1].split(".")[0] : url;
}

function sortOps(ops) {
    return [...ops].sort((a, b) => a.key.localeCompare(b.key));
}

export function renderReportLines(diff) {
    const lines = [];
    for (const op of diff.newOfficial) {
        lines.push(`NEW_OFFICIAL_ENDPOINT: ${op.method} ${stripV1(op.rawPath)}  (operationId=${op.operationId ?? "n/a"})`);
    }
    for (const note of diff.hostNotes) lines.push(`CUSTOM_BETTER: ${note}`);
    for (const note of diff.authNotes) lines.push(`CUSTOM_BETTER: ${note}`);
    for (const op of diff.customBetter) {
        lines.push(`CUSTOM_BETTER: ${op.method} ${op.rawPath} present only in custom (live-status=${op.liveStatus ?? "n/a"})`);
    }
    for (const conflict of diff.conflicts) {
        lines.push(`CONFLICT: ${conflict.key} — ${conflict.reasons.join("; ")}`);
    }
    for (const entry of diff.droppedParameters) {
        lines.push(`DROPPED_OFFICIAL_PARAM: ${entry.key} — official declares ${entry.dropped.join(", ")}; custom does not`);
    }
    return lines;
}

function stripV1(rawPath) {
    return String(rawPath).replace(/^\/v1(?=\/)/, "");
}

export function buildOfficialDriftReport({ officialFile = SPEC_PATHS.official } = {}) {
    const officialDoc = loadSpecFile(officialFile);
    const correctedDoc = loadSpecFile(SPEC_PATHS.corrected);

    const official = indexOperations(officialDoc);
    const corrected = indexOperations(correctedDoc);
    const officialSchemes = securitySchemeIndex(officialDoc);
    const correctedSchemes = securitySchemeIndex(correctedDoc);

    const diff = computeDiff({ official, corrected, officialSchemes, correctedSchemes });

    return { official, corrected, officialSchemes, correctedSchemes, diff };
}
