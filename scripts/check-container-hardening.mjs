#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { isDirectInvocation } from "./lib/script-files.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const COMPOSE_PATH = "deploy/mcp-remote/compose.yaml";
export const OAUTH_COMPOSE_PATH = "deploy/mcp-remote/oauth/compose.yaml";
export const DOCKERFILE_PATH = "mcp/Dockerfile.remote";
const MCP_IMAGE_SERVICES = ["mcp", "admin"];
// The stage of the Dockerfile that holds the digest-pinned Node image.
const PINNED_STAGE = "pinned";
const DIGEST_PINNED = /^[^\s@]+@sha256:[0-9a-f]{64}$/;

export function composeDefault(value) {
    if (typeof value !== "string") return undefined;
    const interpolated = value.match(/^\$\{[A-Za-z_][A-Za-z0-9_]*(?::?-)(.*)\}$/);
    if (interpolated) return interpolated[1];
    return value.includes("${") ? undefined : value;
}

export function checkCompose(source, composePath = OAUTH_COMPOSE_PATH) {
    const failures = [];
    let doc;
    try {
        doc = parse(source);
    } catch (error) {
        return { failures: [`${composePath}: not valid YAML (${error.message})`] };
    }
    const services = doc?.services;
    if (services == null || typeof services !== "object") {
        return { failures: [`${composePath}: no services`] };
    }
    for (const [name, service] of Object.entries(services)) {
        const securityOpt = Array.isArray(service?.security_opt) ? service.security_opt : [];
        if (!securityOpt.includes("no-new-privileges:true")) {
            failures.push(`${composePath}: service ${name} must set security_opt no-new-privileges:true`);
        }
    }
    const oauth = composePath === OAUTH_COMPOSE_PATH;
    for (const name of oauth ? MCP_IMAGE_SERVICES : ["mcp"]) {
        const service = services[name];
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
        if (mcp?.ports?.length !== 1 || !/^127\.0\.0\.1:\d+:\d+$/.test(mcp.ports[0])) {
            failures.push(`${composePath}: publish only on host loopback`);
        }
        for (const field of ["mem_limit", "cpus", "pids_limit"]) {
            if (!(Number.parseFloat(mcp?.[field]) > 0)) failures.push(`${composePath}: set a positive ${field}`);
        }
    }
    const postgresImage = composeDefault(services.postgres?.image);
    if (oauth && (!postgresImage?.startsWith("postgres:") || !DIGEST_PINNED.test(postgresImage))) {
        failures.push(
            `${composePath}: postgres image default must be a digest-pinned postgres:<tag>@sha256:<digest> (got ${JSON.stringify(postgresImage ?? null)})`,
        );
    }
    for (const [name, service] of Object.entries(services)) {
        if (service?.build === undefined) continue;
        const nodeImage = composeDefault(service.build.args?.NODE_IMAGE);
        if (nodeImage !== PINNED_STAGE) {
            failures.push(
                `${composePath}: ${name} build arg NODE_IMAGE must default to ${PINNED_STAGE}, the stage of ${DOCKERFILE_PATH} (got ${JSON.stringify(nodeImage ?? null)})`,
            );
        }
    }
    return { failures };
}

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

/** The Node image of the stage `pinned`, or undefined when it has no digest. */
export function pinnedNodeImage(source) {
    const from = instructions(source).find((step) => step.keyword === "FROM" && step.args.endsWith(` AS ${PINNED_STAGE}`));
    const image = from?.args.split(" ")[0];
    return image?.startsWith("node:") && DIGEST_PINNED.test(image) ? image : undefined;
}

/** The images that the container proofs use: the same pins as the service. */
export function servicePins() {
    const oauth = parse(readFileSync(path.join(root, OAUTH_COMPOSE_PATH), "utf8"));
    return {
        node: pinnedNodeImage(readFileSync(path.join(root, DOCKERFILE_PATH), "utf8")),
        postgres: composeDefault(oauth.services.postgres.image),
    };
}

export function checkDockerfile(source) {
    const failures = [];
    const steps = instructions(source);
    const nodeImageArg = steps.find((step) => step.keyword === "ARG" && /^NODE_IMAGE(?:=|$)/.test(step.args));
    const nodeImage = nodeImageArg?.args.split("=").slice(1).join("=");
    if (nodeImage !== PINNED_STAGE) {
        failures.push(
            `${DOCKERFILE_PATH}: ARG NODE_IMAGE must default to ${PINNED_STAGE} (got ${JSON.stringify(nodeImage ?? null)})`,
        );
    }
    const froms = steps.filter((step) => step.keyword === "FROM");
    if (pinnedNodeImage(source) === undefined) {
        failures.push(`${DOCKERFILE_PATH}: FROM node:<tag>@sha256:<digest> AS ${PINNED_STAGE} is missing`);
    }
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
    return { failures };
}

function main() {
    const compose = checkCompose(readFileSync(path.join(root, COMPOSE_PATH), "utf8"), COMPOSE_PATH);
    const oauth = checkCompose(readFileSync(path.join(root, OAUTH_COMPOSE_PATH), "utf8"));
    const dockerfile = checkDockerfile(readFileSync(path.join(root, DOCKERFILE_PATH), "utf8"));
    const failures = [...compose.failures, ...oauth.failures, ...dockerfile.failures];
    if (failures.length > 0) {
        console.error(`container hardening contract failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
        process.exit(1);
    }
    console.log(`container hardening contract passed (${COMPOSE_PATH}, ${OAUTH_COMPOSE_PATH}, ${DOCKERFILE_PATH})`);
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) main();
