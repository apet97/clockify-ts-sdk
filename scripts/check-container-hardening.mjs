#!/usr/bin/env node
// Offline hardening contract for the remote MCP service container. Parses the
// real deploy/mcp-remote/compose.yaml and mcp/Dockerfile.remote (no Docker
// daemon, no network) and fails if a hardening invariant is dropped:
//
// - compose: the MCP-image services (`mcp`, `admin`) run `read_only: true` with
//   `cap_drop: [ALL]`; every service sets `no-new-privileges:true`; the
//   `postgres` image and the `mcp` build's `NODE_IMAGE` arg DEFAULT to a
//   digest-pinned reference (an override env var may replace them, the
//   committed default may not float).
// - Dockerfile: `ARG NODE_IMAGE` defaults to a digest-pinned reference, every
//   `FROM` builds on it (or on another digest-pinned image), the final stage
//   runs as `USER node`, and `STOPSIGNAL SIGTERM` keeps the graceful drain.
//
// The container smoke/service proofs exercise the built image; this gate is
// the cheap PR-time guard that the committed files still ask for it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { reportGateFailure, reportGateSuccess } from "./lib/gate-failure-footer.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const COMPOSE_PATH = "deploy/mcp-remote/compose.yaml";
export const OAUTH_COMPOSE_PATH = "deploy/mcp-remote/oauth/compose.yaml";
export const DOCKERFILE_PATH = "mcp/Dockerfile.remote";
const MCP_IMAGE_SERVICES = ["mcp", "admin"];
const DIGEST_PINNED = /^[^\s@]+@sha256:[0-9a-f]{64}$/;

/** The committed default of a compose value: `${VAR:-default}` -> `default`,
 *  a literal stays itself. `${VAR}` / `${VAR:?msg}` have no default. */
export function composeDefault(value) {
    if (typeof value !== "string") return undefined;
    const interpolated = value.match(/^\$\{[A-Za-z_][A-Za-z0-9_]*(?::?-)(.*)\}$/);
    if (interpolated) return interpolated[1];
    return value.includes("${") ? undefined : value;
}

/** @returns {{ failures: string[], checks: number }} */
export function checkCompose(source, composePath = OAUTH_COMPOSE_PATH) {
    const failures = [];
    let checks = 0;
    let doc;
    try {
        doc = parse(source);
    } catch (error) {
        return { failures: [`${composePath}: not valid YAML (${error.message})`], checks: 1 };
    }
    const services = doc?.services;
    if (services == null || typeof services !== "object") {
        return { failures: [`${composePath}: no services`], checks: 1 };
    }
    for (const [name, service] of Object.entries(services)) {
        checks += 1;
        const securityOpt = Array.isArray(service?.security_opt) ? service.security_opt : [];
        if (!securityOpt.includes("no-new-privileges:true")) {
            failures.push(`${composePath}: service ${name} must set security_opt no-new-privileges:true`);
        }
    }
    const oauth = composePath === OAUTH_COMPOSE_PATH;
    for (const name of oauth ? MCP_IMAGE_SERVICES : ["mcp"]) {
        const service = services[name];
        checks += 2;
        if (service == null) {
            failures.push(`${composePath}: service ${name} is missing`);
            continue;
        }
        if (service.read_only !== true) failures.push(`${composePath}: service ${name} must set read_only: true`);
        const capDrop = Array.isArray(service.cap_drop) ? service.cap_drop : [];
        if (!capDrop.includes("ALL")) failures.push(`${composePath}: service ${name} must cap_drop ALL`);
    }
    if (!oauth) {
        const mcp = services.mcp;
        checks += 4;
        if (mcp?.ports?.length !== 1 || !/^127\.0\.0\.1:\d+:\d+$/.test(mcp.ports[0])) {
            failures.push(`${composePath}: publish only on host loopback`);
        }
        for (const field of ["mem_limit", "cpus", "pids_limit"]) {
            if (!(Number.parseFloat(mcp?.[field]) > 0)) failures.push(`${composePath}: set a positive ${field}`);
        }
    }
    const postgresImage = composeDefault(services.postgres?.image);
    if (oauth) checks += 1;
    if (oauth && (!postgresImage?.startsWith("postgres:") || !DIGEST_PINNED.test(postgresImage))) {
        failures.push(
            `${composePath}: postgres image default must be a digest-pinned postgres:<tag>@sha256:<digest> (got ${JSON.stringify(postgresImage ?? null)})`,
        );
    }
    checks += 1;
    const nodeImage = composeDefault(services.mcp?.build?.args?.NODE_IMAGE);
    if (!nodeImage || !DIGEST_PINNED.test(nodeImage)) {
        failures.push(
            `${composePath}: mcp build arg NODE_IMAGE default must be digest-pinned <image>@sha256:<digest> (got ${JSON.stringify(nodeImage ?? null)})`,
        );
    }
    return { failures, checks };
}

/** Dockerfile instructions with line continuations joined and comments dropped. */
function instructions(source) {
    const joined = source.replace(/\\\r?\n/g, " ");
    return joined
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("#"))
        .map((line) => {
            const [keyword = "", ...rest] = line.split(/\s+/);
            return { keyword: keyword.toUpperCase(), args: rest.join(" ") };
        });
}

/** @returns {{ failures: string[], checks: number }} */
export function checkDockerfile(source) {
    const failures = [];
    const steps = instructions(source);
    const nodeImageArg = steps.find((step) => step.keyword === "ARG" && /^NODE_IMAGE(?:=|$)/.test(step.args));
    const nodeImage = nodeImageArg?.args.split("=").slice(1).join("=");
    if (!nodeImage || !DIGEST_PINNED.test(nodeImage)) {
        failures.push(
            `${DOCKERFILE_PATH}: ARG NODE_IMAGE must default to a digest-pinned <image>@sha256:<digest> (got ${JSON.stringify(nodeImage ?? null)})`,
        );
    }
    const froms = steps.filter((step) => step.keyword === "FROM");
    if (froms.length === 0) failures.push(`${DOCKERFILE_PATH}: no FROM instruction`);
    for (const from of froms) {
        const image = from.args.replace(/^--platform=\S+\s+/, "").split(/\s+/)[0] ?? "";
        if (image !== "${NODE_IMAGE}" && !DIGEST_PINNED.test(image)) {
            failures.push(`${DOCKERFILE_PATH}: FROM ${image} must use \${NODE_IMAGE} or a digest-pinned image`);
        }
    }
    const lastFrom = steps.lastIndexOf(froms.at(-1));
    const finalStage = lastFrom >= 0 ? steps.slice(lastFrom + 1) : [];
    const finalUser = finalStage.filter((step) => step.keyword === "USER").at(-1)?.args;
    if (finalUser !== "node") {
        failures.push(`${DOCKERFILE_PATH}: the final stage must run as USER node (got ${JSON.stringify(finalUser ?? null)})`);
    }
    const stopSignal = steps.filter((step) => step.keyword === "STOPSIGNAL").at(-1)?.args;
    if (stopSignal !== "SIGTERM") {
        failures.push(`${DOCKERFILE_PATH}: STOPSIGNAL must be SIGTERM (got ${JSON.stringify(stopSignal ?? null)})`);
    }
    const health = finalStage.filter(step => step.keyword === "HEALTHCHECK").at(-1)?.args ?? "";
    if (!health.includes('CMD ["node",') || !health.includes("/healthz")) {
        failures.push(`${DOCKERFILE_PATH}: final stage requires a Node HEALTHCHECK for /healthz`);
    }
    return { failures, checks: 4 + froms.length };
}

function main() {
    const compose = checkCompose(readFileSync(path.join(root, COMPOSE_PATH), "utf8"), COMPOSE_PATH);
    const oauth = checkCompose(readFileSync(path.join(root, OAUTH_COMPOSE_PATH), "utf8"));
    const dockerfile = checkDockerfile(readFileSync(path.join(root, DOCKERFILE_PATH), "utf8"));
    const failures = [...compose.failures, ...oauth.failures, ...dockerfile.failures];
    if (failures.length > 0) {
        reportGateFailure({ label: "container hardening contract", failures, makeTarget: "container-hardening" });
    }
    reportGateSuccess({
        checksExecuted: compose.checks + oauth.checks + dockerfile.checks,
        makeTarget: "container-hardening",
        extra: `${COMPOSE_PATH}, ${OAUTH_COMPOSE_PATH}, ${DOCKERFILE_PATH}`,
    });
}

if (import.meta.url === `file://${process.argv[1]}`) main();
