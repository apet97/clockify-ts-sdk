import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { parse } from "yaml";

import {
    checkCompose,
    checkDockerfile,
    COMPOSE_PATH,
    OAUTH_COMPOSE_PATH,
    composeDefault,
    DOCKERFILE_PATH,
    servicePins,
} from "./check-container-hardening.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const compose = readFileSync(path.join(root, OAUTH_COMPOSE_PATH), "utf8");
const dockerfile = readFileSync(path.join(root, DOCKERFILE_PATH), "utf8");

function mutate(source, from, to) {
    const next = source.replace(from, to);
    assert.notEqual(next, source, `mutation did not apply: ${from}`);
    return next;
}

test("the committed compose.yaml and Dockerfile.remote pass", () => {
    assert.deepEqual(checkCompose(compose).failures, []);
    assert.deepEqual(checkDockerfile(dockerfile).failures, []);
});

test("the checker passes end to end on the real files", () => {
    const out = execFileSync(process.execPath, [path.join(root, "scripts/check-container-hardening.mjs")], {
        encoding: "utf8",
    });
    assert.match(out, /container hardening contract passed/);
});

test("composeDefault reads the committed default, never the override", () => {
    assert.equal(composeDefault("${IMG:-postgres:17@sha256:abc}"), "postgres:17@sha256:abc");
    assert.equal(composeDefault("${IMG-node:22}"), "node:22");
    assert.equal(composeDefault("${IMG:?must set}"), undefined);
    assert.equal(composeDefault("${IMG}"), undefined);
    assert.equal(composeDefault("postgres:17"), "postgres:17");
});

test("compose: dropping read_only on the mcp service is red", () => {
    const mutated = mutate(compose, /(\n {4}depends_on:\n {6}postgres:\n {8}condition: service_healthy\n) {4}read_only: true\n/, "$1");
    assert.match(checkCompose(mutated).failures.join("\n"), /service mcp must set read_only: true/);
});

test("compose: read_only: false on admin is red", () => {
    const at = compose.indexOf("  admin:");
    const mutated = compose.slice(0, at) + compose.slice(at).replace("read_only: true\n    tmpfs", "read_only: false\n    tmpfs");
    assert.match(checkCompose(mutated).failures.join("\n"), /service admin must set read_only: true/);
});

test("compose: removing no-new-privileges from postgres is red", () => {
    const mutated = mutate(compose, "    security_opt:\n      - no-new-privileges:true\n    logging:", "    logging:");
    assert.match(checkCompose(mutated).failures.join("\n"), /service postgres must set security_opt no-new-privileges:true/);
});

test("compose: no-new-privileges:false is red", () => {
    const mutated = mutate(compose, "no-new-privileges:true", "no-new-privileges:false");
    assert.ok(checkCompose(mutated).failures.some((f) => /no-new-privileges:true/.test(f)));
});

test("compose: an unpinned postgres default is red", () => {
    const mutated = mutate(compose, /(postgres:[^@\s]+)@sha256:[0-9a-f]{64}/, "$1");
    assert.match(checkCompose(mutated).failures.join("\n"), /postgres image default must be a digest-pinned/);
});

test("compose: a NODE_IMAGE default other than the pinned stage is red", () => {
    const mutated = mutate(compose, "${CLOCKIFY_MCP_NODE_IMAGE:-pinned}", "${CLOCKIFY_MCP_NODE_IMAGE:-node:24-slim}");
    assert.match(checkCompose(mutated).failures.join("\n"), /NODE_IMAGE must default to pinned.*node:24-slim/);
});

test("compose: dropping cap_drop ALL on mcp is red", () => {
    const mutated = mutate(compose, "    cap_drop:\n      - ALL\n    security_opt:\n      - no-new-privileges:true\n    restart:", "    security_opt:\n      - no-new-privileges:true\n    restart:");
    assert.match(checkCompose(mutated).failures.join("\n"), /service mcp must cap_drop ALL/);
});

test("Dockerfile: a pinned stage without a digest is red", () => {
    const mutated = mutate(dockerfile, /(FROM node:[^@\s]+)@sha256:[0-9a-f]{64}/, "$1");
    assert.match(checkDockerfile(mutated).failures.join("\n"), /FROM node:<tag>@sha256:<digest> AS pinned is missing/);
});

test("Dockerfile: a NODE_IMAGE default other than the pinned stage is red", () => {
    const mutated = mutate(dockerfile, "ARG NODE_IMAGE=pinned", "ARG NODE_IMAGE=node:24-slim");
    assert.match(checkDockerfile(mutated).failures.join("\n"), /ARG NODE_IMAGE must default to pinned/);
});

test("the proofs read the pins of the service", () => {
    const { node, postgres } = servicePins();
    assert.match(node, /^node:[^@\s]+@sha256:[0-9a-f]{64}$/);
    assert.match(postgres, /^postgres:[^@\s]+@sha256:[0-9a-f]{64}$/);
});

test("Dockerfile: a FROM that bypasses NODE_IMAGE with a floating tag is red", () => {
    const mutated = mutate(dockerfile, "FROM ${NODE_IMAGE} AS runtime", "FROM node:22-slim AS runtime");
    assert.match(checkDockerfile(mutated).failures.join("\n"), /FROM node:22-slim must use/);
});

test("Dockerfile: removing USER node is red", () => {
    const mutated = mutate(dockerfile, "\nUSER node\n", "\n");
    assert.match(checkDockerfile(mutated).failures.join("\n"), /final stage must run as USER node/);
});

test("Dockerfile: USER node only in an earlier stage is red", () => {
    const moved = mutate(dockerfile, "\nUSER node\n", "\n");
    const mutated = mutate(moved, "WORKDIR /workspace\n", "WORKDIR /workspace\nUSER node\n");
    assert.match(checkDockerfile(mutated).failures.join("\n"), /final stage must run as USER node/);
});

test("Dockerfile: a different or missing STOPSIGNAL is red", () => {
    assert.match(
        checkDockerfile(mutate(dockerfile, "STOPSIGNAL SIGTERM", "STOPSIGNAL SIGKILL")).failures.join("\n"),
        /STOPSIGNAL must be SIGTERM/,
    );
    assert.match(
        checkDockerfile(mutate(dockerfile, "STOPSIGNAL SIGTERM\n", "")).failures.join("\n"),
        /STOPSIGNAL must be SIGTERM/,
    );
});

test("API-key Compose requires loopback publication and bounded resources", () => {
    const primary = readFileSync(path.join(root, COMPOSE_PATH), "utf8");
    for (const setting of ["mem_limit", "cpus", "pids_limit"]) {
        const changed = mutate(primary, new RegExp("    " + setting + ": [^\n]+\n"), "");
        assert.ok(checkCompose(changed, COMPOSE_PATH).failures.some(f => f.includes(setting)));
    }
    const exposed = mutate(primary, "127.0.0.1:3000:3000", "3000:3000");
    assert.ok(checkCompose(exposed, COMPOSE_PATH).failures.some(f => f.includes("loopback")));
});

test("image liveness requires a Node healthcheck against /healthz", () => {
    const missing = mutate(dockerfile, /^HEALTHCHECK .*$/m, "");
    assert.ok(checkDockerfile(missing).failures.some(f => f.includes("HEALTHCHECK")));
});

for (const composePath of [COMPOSE_PATH, OAUTH_COMPOSE_PATH]) {
    test(`${composePath} leaves the Clockify timeout unset, so that a write keeps its own 30 seconds`, () => {
        const { environment } = parse(readFileSync(path.join(root, composePath), "utf8")).services.mcp;
        assert.equal(composeDefault(environment.CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS), "");
    });

    test(`${composePath} readiness sends the configured public Host through loopback`, async () => {
        const primary = parse(readFileSync(path.join(root, composePath), "utf8"));
        const [cmd, node, ...args] = primary.services.mcp.healthcheck.test;
        assert.deepEqual([cmd, node], ["CMD", "node"]);
        const host = "mcp.probe.invalid";
        const probe = createServer((req, res) => {
            res.writeHead(req.headers.host === host && req.url === "/readyz" ? 200 : 403).end();
        });
        await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
        try {
            await promisify(execFile)(process.execPath, args, { env: {
                CLOCKIFY_MCP_HOST_ALLOWLIST: host, CLOCKIFY_MCP_PORT: String(probe.address().port),
            } });
        } finally {
            await new Promise(resolve => probe.close(resolve));
        }
    });
}
