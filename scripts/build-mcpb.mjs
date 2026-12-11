#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
    cpSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    artifactPaths,
    createBuildReceipt,
    findStaleArtifacts,
    selectMcpbLocalDistEntries,
    validateArchiveEntries,
    validateMcpbLocalDistFiles,
    validateSpdxDocument,
} from "./mcpb-artifacts.mjs";
import { evaluateAuditCommand } from "./lib/npm-audit-exceptions.mjs";

const MCPB = "@anthropic-ai/mcpb@2.1.2";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mcpDir = path.join(root, "mcp");

function fail(message) {
    throw new Error(message);
}

function runJson(command, args, cwd) {
    const result = spawnSync(command, args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
    });
    let parsed;
    let parseError = null;
    try {
        parsed = JSON.parse(result.stdout);
    } catch (error) {
        parseError = error instanceof Error ? error.message : String(error);
    }
    return {
        status: result.status,
        signal: result.signal,
        error: result.error,
        stdout: result.stdout,
        stderr: result.stderr,
        value: parsed,
        parseError,
    };
}

function sha256(file) {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function listRelativeFiles(directory, relative = "") {
    const files = [];
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) files.push(...listRelativeFiles(absolute, childRelative));
        else if (entry.isFile()) files.push(childRelative);
        else fail("staged MCP dist contains an unsupported entry");
    }
    return files;
}

function stageLocalMcpDist(source, destination) {
    const selected = selectMcpbLocalDistEntries(readdirSync(source));
    mkdirSync(destination, { recursive: true });
    for (const entry of selected) {
        cpSync(path.join(source, entry), path.join(destination, entry), { recursive: true });
    }
    validateMcpbLocalDistFiles(listRelativeFiles(destination));
}

function pruneProductionTree(directory, relative = "") {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
        const absolute = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) {
            rmSync(absolute, { recursive: true, force: true });
            continue;
        }
        if (entry.isDirectory()) {
            const lower = entry.name.toLowerCase();
            const parentSegments = relative.toLowerCase().split("/");
            // A dependency may ship compiled JavaScript under dist/src or build/src (@opentelemetry/api does).
            const sourceOutsideDist = lower === "src" && !parentSegments.includes("dist") && !parentSegments.includes("build");
            if (
                sourceOutsideDist ||
                ["test", "tests", "__tests__", ".bin"].includes(lower)
            ) {
                rmSync(absolute, { recursive: true, force: true });
            } else {
                pruneProductionTree(absolute, childRelative);
            }
            continue;
        }
        if (!entry.isFile()) fail("staged dependency tree contains an unsupported entry");
        try {
            validateArchiveEntries([childRelative]);
        } catch {
            rmSync(absolute, { force: true });
        }
    }
}

let stageRoot;
try {
    if (!existsSync(path.join(mcpDir, "dist", "index.js"))) {
        fail("mcp/dist/index.js is missing. Build first: npm run build -w @apet97/clockify115-mcp");
    }
    if (!existsSync(path.join(root, "wrapper", "dist"))) {
        fail("wrapper/dist is missing. Build first: npm run build -w @apet97/clockify115-sdk");
    }

    const mcpPkg = JSON.parse(readFileSync(path.join(mcpDir, "package.json"), "utf8"));
    const wrapperPkg = JSON.parse(readFileSync(path.join(root, "wrapper", "package.json"), "utf8"));
    const version = mcpPkg.version;
    const mcpManifest = JSON.parse(readFileSync(path.join(mcpDir, "manifest.json"), "utf8"));
    if (mcpManifest.version !== version) {
        fail(`mcp/manifest.json ${mcpManifest.version} does not match mcp/package.json ${version}`);
    }

    stageRoot = mkdtempSync(path.join(tmpdir(), "clockify115-mcpb-"));
    const bundleDir = path.join(stageRoot, "bundle");
    const artifacts = artifactPaths(root, version);
    const staleArtifacts = findStaleArtifacts(readdirSync(mcpDir), version);
    if (staleArtifacts.length > 0) {
        fail(`stale MCPB artifacts must be removed before build (${staleArtifacts.length} found)`);
    }
    rmSync(artifacts.bundle, { force: true });
    rmSync(artifacts.sbom, { force: true });
    rmSync(artifacts.receipt, { force: true });

    const packJson = execFileSync(
        "npm",
        ["pack", "-w", "@apet97/clockify115-sdk", "--pack-destination", stageRoot, "--json"],
        { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 },
    );
    const wrapperTarball = JSON.parse(packJson)[0].filename;
    const wrapperTarballPath = path.join(stageRoot, wrapperTarball);
    if (!existsSync(wrapperTarballPath)) {
        fail(`expected wrapper tarball at ${wrapperTarballPath} but it was not produced`);
    }

    mkdirSync(bundleDir, { recursive: true });
    stageLocalMcpDist(path.join(mcpDir, "dist"), path.join(bundleDir, "dist"));
    for (const file of ["manifest.json", "README.md", "LICENSE"]) {
        copyFileSync(path.join(mcpDir, file), path.join(bundleDir, file));
    }

    const stagePkg = {
        name: "clockify115-mcp",
        version,
        type: "module",
        bin: { "clockify115-mcp": "dist/index.js" },
        dependencies: {
            "@modelcontextprotocol/server":
                mcpPkg.dependencies["@modelcontextprotocol/server"],
            zod: mcpPkg.dependencies.zod,
            [wrapperPkg.name]: `file:../${wrapperTarball}`,
        },
        engines: { node: ">=22.13.0" },
    };
    const bundlePkgPath = path.join(bundleDir, "package.json");
    writeFileSync(bundlePkgPath, `${JSON.stringify(stagePkg, null, 2)}\n`);

    execFileSync(
        "npm",
        ["install", "--omit=dev", "--install-links", "--ignore-scripts"],
        { cwd: bundleDir, stdio: "inherit" },
    );

    const audit = runJson("npm", ["audit", "--omit=dev", "--json"], bundleDir);
    const register = JSON.parse(
        readFileSync(path.join(root, "scripts", "contracts", "npm-audit-exceptions.json"), "utf8"),
    );
    const { failures, observed, diagnostics } = evaluateAuditCommand(audit, register);
    if (failures.length > 0) {
        fail(
            `staged production dependency audit failed:\n- ${failures.join("\n- ")}\nDiagnostics: ${JSON.stringify(diagnostics)}`,
        );
    }
    for (const advisory of observed) {
        console.log(
            `build-mcpb: governed advisory ${advisory.id} (${advisory.module}, ${advisory.severity})`,
        );
    }

    const installedPkg = JSON.parse(readFileSync(bundlePkgPath, "utf8"));
    installedPkg.dependencies[wrapperPkg.name] = wrapperPkg.version;
    writeFileSync(bundlePkgPath, `${JSON.stringify(installedPkg, null, 2)}\n`);
    const lockPath = path.join(bundleDir, "package-lock.json");
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    if (lock.packages?.[""]?.dependencies != null) {
        lock.packages[""].dependencies[wrapperPkg.name] = wrapperPkg.version;
    }
    const wrapperLock = lock.packages?.[`node_modules/${wrapperPkg.name}`];
    if (wrapperLock != null) {
        wrapperLock.version = wrapperPkg.version;
        delete wrapperLock.resolved;
        delete wrapperLock.integrity;
    }
    writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    rmSync(path.join(bundleDir, "node_modules", ".package-lock.json"), { force: true });

    const sbom = runJson(
        "npm",
        ["sbom", "--omit=dev", "--sbom-format", "spdx", "--sbom-type", "application"],
        bundleDir,
    );
    if (sbom.status !== 0 || sbom.signal !== null || sbom.error !== undefined || sbom.value === undefined) {
        fail("npm sbom failed or returned invalid JSON for the staged production install");
    }
    validateSpdxDocument(sbom.value, version);
    if (JSON.stringify(sbom.value).includes(stageRoot)) {
        fail("generated SPDX document contains the temporary staging path");
    }
    writeFileSync(artifacts.sbom, `${JSON.stringify(sbom.value, null, 2)}\n`, { mode: 0o600 });

    rmSync(lockPath, { force: true });
    pruneProductionTree(bundleDir);

    execFileSync("npx", ["--yes", `--package=${MCPB}`, "mcpb", "pack", bundleDir, artifacts.bundle], {
        stdio: "inherit",
    });

    const bundleBytes = statSync(artifacts.bundle).size;
    const sbomBytes = statSync(artifacts.sbom).size;
    if (bundleBytes <= 0 || sbomBytes <= 0) {
        fail("produced MCPB or SPDX artifact is empty");
    }
    const receipt = createBuildReceipt(version, {
        mcpb: {
            file: path.basename(artifacts.bundle),
            bytes: bundleBytes,
            sha256: sha256(artifacts.bundle),
        },
        spdx: {
            file: path.basename(artifacts.sbom),
            bytes: sbomBytes,
            sha256: sha256(artifacts.sbom),
        },
    });
    writeFileSync(artifacts.receipt, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
    console.log(
        JSON.stringify({
            ok: true,
            ...receipt,
            productionAuditObserved: observed.length,
            productionAuditGoverned: true,
        }),
    );
} catch (err) {
    console.error(`build-mcpb: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
} finally {
    if (stageRoot) {
        rmSync(stageRoot, { recursive: true, force: true });
    }
}
