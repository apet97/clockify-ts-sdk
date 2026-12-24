#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { createClockifyMcpHttpHandler, toClockifyMcpNodeHandler } from "../src/http.ts";
import { requiredScopeForRisk } from "../src/remote/scopes.ts";
import { REMOTE_SCOPES } from "../src/remote/types.ts";
import { ToolAuthorizationError } from "../src/tool-authorization.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, "..");
/** The two wires that the server speaks: the stateless one, and the handshake of older hosts. */
export const REVISIONS = ["2026-07-28", "2025-11-25"];
const baselinePath = (revision) => path.join(packageRoot, `conformance-baseline-${revision}.yml`);
const CONFORMANCE_TOKEN = "conformance-offline-token";
const ISSUER = "https://issuer.conformance.invalid/";

function offlineClient() {
    const refuse = new Proxy(function () {}, {
        get: (_target, property) => (property === "then" ? undefined : refuse),
        apply: () => Promise.reject(new Error("Clockify is not reachable from the conformance harness")),
    });
    return refuse;
}

function offlineContext(scopes) {
    return {
        workspaceId: "ws-conformance",
        client: offlineClient(),
        authorizeTool: ({ risk }) => {
            const required = requiredScopeForRisk(risk);
            if (!scopes.includes(required)) {
                throw new ToolAuthorizationError(`this tool requires the ${required} scope`);
            }
        },
    };
}

async function startConformanceServer() {
    const listener = createServer();
    await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const { port } = listener.address();
    const publicUrl = new URL(`https://localhost:${port}/mcp`);
    const scopes = [...REMOTE_SCOPES];
    const service = createClockifyMcpHttpHandler({
        verifier: {
            async verifyAccessToken(token) {
                if (token !== CONFORMANCE_TOKEN) throw new Error("invalid token");
                return {
                    token: "",
                    clientId: "conformance",
                    scopes,
                    expiresAt: Math.floor(Date.now() / 1000) + 600,
                    resource: publicUrl,
                    extra: { clockifyPrincipal: { issuer: ISSUER, subject: "conformance" } },
                };
            },
        },
        resolveContext: async () => offlineContext(scopes),
        publicUrl,
        hostAllowlist: [`localhost:${port}`, `127.0.0.1:${port}`],
        originAllowlist: [`http://localhost:${port}`, `http://127.0.0.1:${port}`],
        oauthMetadata: {
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}authorize`,
            token_endpoint: `${ISSUER}token`,
            response_types_supported: ["code"],
        },
        trustedIssuer: ISSUER,
        logger: () => {},
    });
    service.setReady(true);
    const nodeHandler = toClockifyMcpNodeHandler(service);
    listener.on("request", (request, response) => {
        request.headers.authorization = `Bearer ${CONFORMANCE_TOKEN}`;
        void nodeHandler(request, response).catch(() => {
            if (!response.headersSent) response.writeHead(500);
            response.end();
        });
    });
    return {
        url: `http://127.0.0.1:${port}/mcp`,
        async close() {
            await service.close();
            listener.closeAllConnections();
            await new Promise((resolve) => listener.close(resolve));
        },
    };
}

function conformanceFile(...segments) {
    const require = createRequire(path.join(packageRoot, "package.json"));
    const manifest = require.resolve("@modelcontextprotocol/conformance/package.json");
    return path.join(path.dirname(manifest), ...segments);
}

const serverEntries = (file) => parse(fs.readFileSync(file, "utf8")).server;
/** The scenarios that a revision requires of a server. The tool runs some more and does not count them. */
export const requiredScenarios = (revision) => serverEntries(conformanceFile("requirements", `${revision}.yaml`));
/** Each entry is `<scenario>`, or `<scenario>:<check-id>` for one check of it. */
export const expectedFailures = (revision) => serverEntries(baselinePath(revision));

function readChecks(outputDir) {
    const scenarios = {};
    for (const entry of fs.readdirSync(outputDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const file = path.join(outputDir, entry.name, "checks.json");
        if (!fs.existsSync(file)) continue;
        const scenario = entry.name.replace(/^server-/u, "").replace(/-\d{4}-\d{2}-\d{2}T.*$/u, "");
        const checks = JSON.parse(fs.readFileSync(file, "utf8"));
        scenarios[scenario] = checks.map((check) => {
            const message = check.errorMessage ?? check.details?.message;
            return { id: check.id, status: check.status, ...(message === undefined ? {} : { message }) };
        });
    }
    return scenarios;
}

export async function runConformance({ revision, timeoutMs = 240_000 }) {
    const server = await startConformanceServer();
    const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "clockify-mcp-conformance-"));
    try {
        const args = [
            conformanceFile("dist", "index.js"),
            "server",
            "--url",
            server.url,
            "--requirements",
            revision,
            "--expected-failures",
            baselinePath(revision),
            "--output-dir",
            outputDir,
        ];
        const child = spawn(process.execPath, args, {
            cwd: outputDir,
            env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "" },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
        const exitCode = await new Promise((resolve) => child.on("close", (code) => resolve(code ?? 1)));
        clearTimeout(timer);
        return { exitCode, output, scenarios: readChecks(outputDir) };
    } finally {
        await server.close();
        fs.rmSync(outputDir, { recursive: true, force: true });
    }
}

export function summarize(scenarios) {
    return Object.entries(scenarios)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([scenario, checks]) => {
            const failures = checks.filter((check) => check.status === "FAILURE");
            const warnings = checks.filter((check) => check.status === "WARNING");
            const passed = checks.filter((check) => check.status === "SUCCESS").length;
            return { scenario, passed, warnings, failures };
        });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const argv = process.argv.slice(2);
    for (const revision of REVISIONS) {
        const result = await runConformance({ revision });
        const summary = summarize(result.scenarios);
        if (argv.includes("--json")) {
            console.log(JSON.stringify({ revision, exitCode: result.exitCode, summary }, null, 2));
        } else {
            process.stdout.write(result.output);
            for (const row of summary) {
                console.log(
                    `${row.failures.length > 0 ? "FAIL" : row.warnings.length > 0 ? "WARN" : "PASS"} ${revision} ${row.scenario} (${row.passed} passed, ${row.warnings.length} warnings, ${row.failures.length} failed)`,
                );
            }
        }
        process.exitCode ||= result.exitCode;
    }
}
