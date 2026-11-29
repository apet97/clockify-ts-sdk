import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const RUNTIME_PACKAGES = {
    "@apet97/clockify-mcp-115": ["mcp/package.json", "mcp"],
    "clockify-sdk-ts-115": ["wrapper/package.json", "wrapper"],
    "@modelcontextprotocol/node": [
        "node_modules/@modelcontextprotocol/node/package.json",
        "node_modules/@modelcontextprotocol/node",
    ],
    "@modelcontextprotocol/server": [
        "node_modules/@modelcontextprotocol/server/package.json",
        "node_modules/@modelcontextprotocol/server",
    ],
    jose: ["node_modules/jose/package.json", "node_modules/jose"],
    pg: ["node_modules/pg/package.json", "node_modules/pg"],
    zod: ["node_modules/zod/package.json", "node_modules/zod"],
};

const EXPECTED_ENTRYPOINT = ["node", "/srv/clockify-mcp/mcp/dist/http-main.js"];

/** Require a registry/path reference bound to one exact manifest digest. */
export function requireDigestImageReference(value, label) {
    if (typeof value !== "string" || !/^[^\s@]+@sha256:[0-9a-f]{64}$/u.test(value)) {
        throw new Error(`${label} must be an image reference qualified by one sha256 digest`);
    }
    return value;
}

export async function verifyRemoteImage(options) {
    if (!/^sha256:[0-9a-f]{64}$/u.test(options.imageId)) {
        throw new Error("remote candidate image id is not immutable");
    }
    const inspected = JSON.parse(
        await options.run("docker", ["image", "inspect", options.imageId], {
            timeoutMs: 15_000,
        }),
    );
    const image = inspected[0];
    if (image?.Id !== options.imageId) {
        throw new Error("remote image inspect did not resolve the candidate id exactly");
    }
    const config = image.Config;
    if (config?.User !== "node") {
        throw new Error(`remote image must run as node, found ${JSON.stringify(config?.User)}`);
    }
    if (JSON.stringify(config?.Entrypoint) !== JSON.stringify(EXPECTED_ENTRYPOINT)) {
        throw new Error("remote image entrypoint is not clockify115-mcp-http");
    }
    if (
        config?.Labels?.["org.opencontainers.image.revision"] !== options.expectedRevision ||
        config?.Labels?.["org.opencontainers.image.version"] !== options.expectedVersion
    ) {
        throw new Error("remote image OCI revision/version labels are incorrect");
    }

    const countScript = "const l=require('./node_modules/.package-lock.json'); console.log(Object.keys(l.packages).filter(p=>p.includes('node_modules/') && require('node:fs').existsSync(p+'/package.json')).length)";
    const installed = await options.run("docker", ["run", "--rm", "--name", options.containerName,
        "--label", options.label, "--network", "none", "--read-only", "--entrypoint", "node",
        options.imageId, "-e", countScript], { containerName: options.containerName, timeoutMs: 30_000 });
    console.log(`Runtime image: ${image.Size} bytes, ${installed.trim()} installed dependency directories (including workspace links)`);

    const paths = Object.fromEntries(
        Object.entries(RUNTIME_PACKAGES).map(([name, [path]]) => [name, path]),
    );
    const script = `
        const fs = require("node:fs");
        const paths = ${JSON.stringify(paths)};
        console.log(JSON.stringify(Object.fromEntries(
            Object.entries(paths).map(([name, path]) => [
                name,
                JSON.parse(fs.readFileSync("/srv/clockify-mcp/" + path, "utf8")).version,
            ]),
        )));
        for (const forbidden of [
            "node_modules/@modelcontextprotocol/sdk/package.json",
            "node_modules/@modelcontextprotocol/ext-apps/package.json",
        ]) {
            if (fs.existsSync("/srv/clockify-mcp/" + forbidden)) {
                throw new Error("App-only MCP dependency entered the runtime image: " + forbidden);
            }
        }
    `;
    const actual = JSON.parse(
        await options.run(
            "docker",
            [
                "run",
                "--rm",
                "--name",
                options.containerName,
                "--label",
                options.label,
                "--network",
                "none",
                "--read-only",
                "--cap-drop",
                "ALL",
                "--security-opt",
                "no-new-privileges:true",
                "--entrypoint",
                "node",
                options.imageId,
                "-e",
                script,
            ],
            { containerName: options.containerName, timeoutMs: 2 * 60_000 },
        ),
    );
    for (const [name, [, lockPath]] of Object.entries(RUNTIME_PACKAGES)) {
        const expected = options.packageLock.packages?.[lockPath]?.version;
        if (!expected || actual[name] !== expected) {
            throw new Error(
                `${name} runtime version ${JSON.stringify(actual[name])} does not match lockfile ${JSON.stringify(expected)}`,
            );
        }
    }
}

/** Exercise the shipped binary against loopback mocks inside the candidate.
 * Only the four proof sources are mounted. The runtime and all dependencies
 * come from the image and the isolated network has no external egress. */
export async function proveApiKeyImage({ run, imageId, containerName, label, root }) {
    const proof = "mcp/scripts/api-key-proof.mjs";
    const mounts = [proof, "mcp/scripts/api-key-proof-preload.mjs",
        "mcp/scripts/container-service-proof-http.mjs", "scripts/mock-clockify-server.mjs"]
        .flatMap(file => ["--mount", `type=bind,source=${resolve(root, file)},target=/srv/clockify-mcp/${file},readonly`]);
    const isolation = ["--name", containerName, "--label", label, "--network", "none",
        "--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true",
        "--tmpfs", "/tmp:size=16m,mode=1777"];
    // Run the actual image entrypoint as PID 1 first. Docker executes the
    // image's own HEALTHCHECK here, independently of the HTTP proof driver.
    await run("docker", ["run", "--detach", ...isolation, "--health-interval", "1s", imageId],
        { containerName, timeoutMs: 30_000 });
    try {
        const until = Date.now() + 30_000;
        for (;;) {
            const health = await run("docker", ["inspect", "--format", "{{.State.Health.Status}}", containerName]);
            if (health.trim() === "healthy") break;
            if (Date.now() >= until) throw new Error("API-key image HEALTHCHECK did not pass");
            await delay(250);
        }
        await run("docker", ["kill", "--signal", "SIGTERM", containerName]);
        const code = await run("docker", ["wait", containerName], { timeoutMs: 30_000 });
        if (code.trim() !== "0") throw new Error("API-key entrypoint failed to drain as PID 1");
    } finally {
        await run("docker", ["rm", "--force", containerName]);
    }
    const result = await run("docker", ["run", "--rm", ...isolation, ...mounts, "--entrypoint", "node",
        imageId, proof], { containerName, timeoutMs: 90_000 });
    if (!result.includes("API-key proof passed")) throw new Error("API-key container proof failed");
}
