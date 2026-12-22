#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
    deriveHeadlineCounts,
    validateLiveEvidenceManifest,
} from "./check-live-evidence-manifest.mjs";
import {
    canonicalJsonBytes,
    hashArtifactTree,
    hashRelativeFiles,
    sha256Hex,
    validateApprovalReceipt,
    validateCampaignReceipt,
    writeFileAtomic,
} from "./live/live-evidence-attestation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const refused = (...messages) => ({ ok: false, errors: messages, changed: false });

/** A reader of these files that reads each one once, so that a digest and the parsed content come from the same bytes. */
export function captureInputSnapshot(inputPaths, readFileBytes) {
    const bytesByPath = new Map();
    for (const inputPath of new Set(inputPaths)) {
        try {
            const bytes = readFileBytes(inputPath);
            if (Buffer.isBuffer(bytes)) bytesByPath.set(inputPath, Buffer.from(bytes));
        } catch {
        }
    }
    return (inputPath) => {
        const bytes = bytesByPath.get(inputPath);
        if (!bytes) throw new Error(`input absent from byte snapshot: ${inputPath}`);
        return bytes;
    };
}

export function importLiveEvidenceManifest({
    sourceBytes,
    expectedSha256,
    targetPath,
    campaignReceiptBytes,
    expectedCampaignReceiptSha256,
    campaignReceiptTargetPath,
    approvalReceipt,
    sourceLock,
    operationInventory,
    campaignInputs,
    campaignInputHashes,
    sdkArtifact,
    baseCommitExists,
    nowMs,
}) {
    const errors = [];

    if (!Buffer.isBuffer(sourceBytes)) return refused("sourceBytes must be a Buffer");
    if (typeof expectedSha256 !== "string" || !/^[0-9a-f]{64}$/.test(expectedSha256)) {
        return refused("expectedSha256 must be a 64-character lowercase hex SHA-256 digest");
    }
    if (!Buffer.isBuffer(campaignReceiptBytes)) {
        errors.push("campaignReceiptBytes must be a Buffer");
    }
    if (
        typeof expectedCampaignReceiptSha256 !== "string" ||
        !/^[0-9a-f]{64}$/.test(expectedCampaignReceiptSha256)
    ) {
        errors.push(
            "expectedCampaignReceiptSha256 must be a 64-character lowercase hex SHA-256 digest",
        );
    }
    if (typeof campaignReceiptTargetPath !== "string" || campaignReceiptTargetPath.length === 0) {
        errors.push("campaignReceiptTargetPath is required");
    }
    if (typeof targetPath !== "string" || targetPath.length === 0) {
        errors.push("targetPath is required");
    }
    if (errors.length > 0) return { ok: false, errors, changed: false };

    const importLockPath = `${targetPath}.import.lock`;
    let importLock;
    try {
        importLock = fs.openSync(importLockPath, "wx", 0o600);
    } catch (error) {
        return refused(error?.code === "EEXIST"
            ? "live-evidence import lock is already held"
            : "live-evidence import lock could not be acquired");
    }

    try {
        if (!fs.existsSync(targetPath)) {
            return refused("target manifest is required for compare-and-swap import");
        }
        const suppliedArtifactSha256 = sha256Hex(sourceBytes);
        if (suppliedArtifactSha256 !== expectedSha256) {
            return refused(`artifact hash mismatch: expected ${expectedSha256}, got ${suppliedArtifactSha256}`);
        }
        const suppliedCampaignReceiptSha256 = sha256Hex(campaignReceiptBytes);
        if (suppliedCampaignReceiptSha256 !== expectedCampaignReceiptSha256) {
            return refused(
                `campaign receipt hash mismatch: expected ${expectedCampaignReceiptSha256}, got ${suppliedCampaignReceiptSha256}`,
            );
        }

        let manifest;
        try {
            manifest = JSON.parse(sourceBytes.toString("utf8"));
        } catch (error) {
            return refused(`artifact is not valid JSON: ${error.message}`);
        }

        let campaignReceipt;
        try {
            campaignReceipt = JSON.parse(campaignReceiptBytes.toString("utf8"));
        } catch (error) {
            return refused(`campaign receipt is not valid JSON: ${error.message}`);
        }

        const canonicalManifestBytes = canonicalJsonBytes(manifest);
        const canonicalCampaignReceiptBytes = canonicalJsonBytes(campaignReceipt);
        const canonicalManifestSha256 = sha256Hex(canonicalManifestBytes);
        const canonicalCampaignReceiptSha256 = sha256Hex(canonicalCampaignReceiptBytes);

        errors.push(...validateLiveEvidenceManifest(manifest, { sourceLock, operationInventory }));
        errors.push(
            ...validateCampaignReceipt(campaignReceipt, {
                manifest,
                manifestSha256: canonicalManifestSha256,
                campaignInputs,
                campaignInputHashes,
                sdkArtifact,
                baseCommitExists,
                ...(nowMs === undefined ? {} : { nowMs }),
            }),
        );
        errors.push(
            ...validateApprovalReceipt(approvalReceipt, {
                manifestSha256: canonicalManifestSha256,
                campaignReceiptSha256: canonicalCampaignReceiptSha256,
                campaignCompletedAt: campaignReceipt.completedAt,
                ...(nowMs === undefined ? {} : { nowMs }),
            }),
        );
        if (errors.length > 0) {
            return { ok: false, errors, changed: false };
        }

        const previousBytes = fs.readFileSync(targetPath);
        const previousReceiptBytes = fs.existsSync(campaignReceiptTargetPath)
            ? fs.readFileSync(campaignReceiptTargetPath)
            : null;
        const previousManifestSha256 = sha256Hex(previousBytes);
        const manifestChanged = !previousBytes.equals(canonicalManifestBytes);
        if (manifestChanged && previousManifestSha256 !== campaignReceipt.previousManifestSha256) {
            return refused("target manifest changed after the campaign; compare-and-swap refused the import");
        }
        const receiptChanged =
            previousReceiptBytes === null ||
            !previousReceiptBytes.equals(canonicalCampaignReceiptBytes);
        const changed = manifestChanged || receiptChanged;

        if (!fs.readFileSync(targetPath).equals(previousBytes)) {
            return refused("target manifest changed during import; compare-and-swap refused the write");
        }
        if (receiptChanged)
            writeFileAtomic(campaignReceiptTargetPath, canonicalCampaignReceiptBytes);
        if (manifestChanged) writeFileAtomic(targetPath, canonicalManifestBytes);

        return { ok: true, errors: [], changed, counts: deriveHeadlineCounts(manifest) };
    } finally {
        try {
            fs.closeSync(importLock);
        } finally {
            fs.rmSync(importLockPath, { force: true });
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const args = process.argv.slice(2);
    const indexes = ["--source", "--sha256", "--campaign-receipt", "--campaign-sha256", "--approval"]
        .map((flag) => args.indexOf(flag));
    if (indexes.includes(-1)) {
        console.error(
            "usage: import-live-evidence-manifest.mjs --source <path> --sha256 <64-hex> --campaign-receipt <path> --campaign-sha256 <64-hex> --approval <path>",
        );
        process.exit(2);
    }
    const [sourcePath, expectedSha256, campaignReceiptPath, expectedCampaignReceiptSha256, approvalPath] =
        indexes.map((index) => args[index + 1]);

    for (const [flag, candidatePath] of [
        ["--source", sourcePath],
        ["--campaign-receipt", campaignReceiptPath],
        ["--approval", approvalPath],
    ]) {
        if (candidatePath && fs.existsSync(candidatePath)) continue;
        console.error(`${flag} path does not exist`);
        process.exit(1);
    }

    const sourceBytes = fs.readFileSync(sourcePath);
    const campaignReceiptBytes = fs.readFileSync(campaignReceiptPath);
    const approvalReceipt = JSON.parse(fs.readFileSync(approvalPath, "utf8"));
    const targetPath = path.join(root, "spec", "evidence", "live-evidence-manifest.json");
    const campaignReceiptTargetPath = path.join(
        root,
        "spec",
        "evidence",
        "live-evidence-campaign-receipt.json",
    );
    const contractRelativePath = "spec/evidence/live-evidence-currentness-contract.json";
    const contractBytes = fs.readFileSync(path.join(root, contractRelativePath));
    const contract = JSON.parse(contractBytes.toString("utf8"));
    const currentRead = captureInputSnapshot(contract.campaignInputs, (relativePath) =>
        relativePath === contractRelativePath
            ? contractBytes
            : fs.readFileSync(path.join(root, relativePath)),
    );
    const sourceLock = JSON.parse(currentRead("spec/surface/openapi-source-lock.json").toString("utf8"));
    const operationInventory = JSON.parse(
        currentRead("spec/surface/openapi-operations.json").toString("utf8"),
    ).operations;
    const { hashes: campaignInputHashes } = hashRelativeFiles(
        contract.campaignInputs,
        currentRead,
    );

    const result = importLiveEvidenceManifest({
        sourceBytes,
        expectedSha256,
        targetPath,
        campaignReceiptBytes,
        expectedCampaignReceiptSha256,
        campaignReceiptTargetPath,
        approvalReceipt,
        sourceLock,
        operationInventory,
        campaignInputs: contract.campaignInputs,
        campaignInputHashes,
        sdkArtifact: hashArtifactTree(path.join(root, "wrapper", "dist")),
        baseCommitExists: (commit) =>
            spawnSync("git", ["cat-file", "-e", `${commit}^{commit}`], {
                cwd: root,
                stdio: "ignore",
            }).status === 0,
    });
    if (!result.ok) {
        console.error("import-live-evidence-manifest failed:");
        for (const message of result.errors) console.error(`- ${message}`);
        process.exit(1);
    }
    console.log(
        `import-live-evidence-manifest: ${result.changed ? "wrote" : "no-op (already current)"} ${path.relative(root, targetPath)} (${result.counts.total} operations, live-success=${result.counts["live-success"]})`,
    );
}
