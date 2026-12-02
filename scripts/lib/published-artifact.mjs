import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";

export class PublishedArtifactError extends Error {
    constructor(message, { code } = {}) {
        super(message);
        this.name = "PublishedArtifactError";
        this.code = code;
    }
}

function failClosed(code, message) {
    throw new PublishedArtifactError(
        `published-artifact: ${message} This fails closed rather than falling back to a stale or unverified artifact.`,
        { code },
    );
}

function defaultNpmView(spec) {
    const result = spawnSync("npm", ["view", spec, "dist.tarball", "dist.integrity", "--json"], {
        encoding: "utf8",
    });
    if (result.error) {
        return { ok: false, detail: result.error.message };
    }
    if (result.status !== 0) {
        const detail = (result.stderr ?? "").trim() || `npm view exited with status ${result.status}`;
        return { ok: false, notFound: /\bE404\b/.test(result.stderr ?? ""), detail };
    }
    let parsed;
    try {
        parsed = JSON.parse(result.stdout);
    } catch (err) {
        return { ok: false, detail: `could not parse npm view output as JSON: ${err.message}` };
    }
    return { ok: true, tarball: parsed["dist.tarball"], integrity: parsed["dist.integrity"] };
}

function defaultUnpack(tarballPath, destDir) {
    const result = spawnSync("tar", ["xzf", tarballPath, "-C", destDir], { encoding: "utf8" });
    if (result.error) return { ok: false, detail: result.error.message };
    if (result.status !== 0) {
        const detail = (result.stderr ?? "").trim() || `tar exited with status ${result.status}`;
        return { ok: false, detail };
    }
    return { ok: true };
}

const INTEGRITY_ALGOS = new Set(["sha512", "sha256", "sha1"]);

function integrityDigestMatches(bytes, integrity) {
    const match = /^([a-z0-9]+)-([A-Za-z0-9+/=]+)$/.exec(integrity ?? "");
    if (!match) {
        return { ok: false, reason: `unrecognized integrity format ${JSON.stringify(integrity)}` };
    }
    const [, algo, expectedBase64] = match;
    if (!INTEGRITY_ALGOS.has(algo)) {
        return { ok: false, reason: `unsupported integrity algorithm "${algo}"` };
    }
    const actualBase64 = createHash(algo).update(bytes).digest("base64");
    if (actualBase64 !== expectedBase64) {
        return { ok: false, reason: `${algo} digest mismatch` };
    }
    return { ok: true, reason: null };
}

export async function fetchPublishedArtifact(spec, options = {}) {
    const npmView = options.npmViewImpl ?? defaultNpmView;
    const fetcher = options.fetchImpl ?? globalThis.fetch;
    const unpack = options.unpackImpl ?? defaultUnpack;

    if (typeof spec !== "string" || spec.trim().length === 0) {
        failClosed("invalid-spec", `spec must be a non-empty string, got ${JSON.stringify(spec)}.`);
    }

    const view = await npmView(spec);
    if (!view.ok && view.notFound) {
        failClosed("not-published", `"npm view ${spec}" found no published package.`);
    }
    if (!view.ok) {
        failClosed(
            "registry-unreachable",
            `"npm view ${spec}" failed (${view.detail}). Check registry access and retry.`,
        );
    }
    if (!view.tarball || !view.integrity) {
        failClosed(
            "missing-dist-metadata",
            `"npm view ${spec}" did not return both dist.tarball and dist.integrity.`,
        );
    }

    let response;
    try {
        response = await fetcher(view.tarball);
    } catch (err) {
        failClosed(
            "download-failed",
            `download of ${view.tarball} failed (${err instanceof Error ? err.message : String(err)}).`,
        );
    }
    if (!response.ok) {
        failClosed("download-failed", `download of ${view.tarball} returned HTTP ${response.status}.`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());

    const digestCheck = integrityDigestMatches(bytes, view.integrity);
    if (!digestCheck.ok) {
        failClosed(
            "integrity-mismatch",
            `downloaded tarball for ${spec} does not match the registry's dist.integrity ` +
                `(${digestCheck.reason}). Refusing to unpack a tarball that does not match ` +
                `the registry's own signature.`,
        );
    }

    const unpackedDir = fs.mkdtempSync(path.join(os.tmpdir(), "published-artifact-"));
    const tarballPath = path.join(unpackedDir, "artifact.tgz");
    fs.writeFileSync(tarballPath, bytes);
    const unpackResult = unpack(tarballPath, unpackedDir);
    if (!unpackResult.ok) {
        failClosed("unpack-failed", `unpacking ${tarballPath} failed (${unpackResult.detail}).`);
    }

    return {
        unpackedDir,
        packageDir: path.join(unpackedDir, "package"),
        tarballPath,
        integrity: view.integrity,
        tarballUrl: view.tarball,
    };
}
