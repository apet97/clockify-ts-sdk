import { spawnSync } from "node:child_process";

import {
    ReleaseStateError,
    readState,
    updateStateFile,
} from "./release-state.mjs";

const INTEGRITY = /^sha512-[A-Za-z0-9+/]+=*$/;
const NOT_FOUND = /\bE404\b|\b404\b|not found/i;

function safeText(value) {
    if (value === undefined || value === null) return "";
    return String(value)
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(
            /((?:token|password|secret|authorization|_authToken)\s*[=:]\s*)[^\s]+/gi,
            "$1[redacted]",
        )
        .slice(-2_000);
}

export function commandDiagnostics(result) {
    return {
        status: Number.isInteger(result?.status) ? result.status : null,
        signal: typeof result?.signal === "string" ? result.signal : null,
        stdout: safeText(result?.stdout),
        stderr: safeText(result?.stderr),
        error: result?.error === undefined ? null : safeText(result.error?.message ?? result.error),
    };
}

export function runNpm(args, { cwd = process.cwd() } = {}) {
    const result = spawnSync("npm", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
    });
    return {
        status: result.status,
        signal: result.signal,
        error: result.error,
        stdout: result.stdout ?? "",
        stderr: result.stderr ?? "",
    };
}

export function classifyRegistryIntegrity(result) {
    const diagnostics = commandDiagnostics(result);
    if (diagnostics.error !== null || diagnostics.signal !== null || diagnostics.status === null) {
        return { kind: "query_error", diagnostics };
    }
    if (diagnostics.status === 0) {
        const integrity = String(result.stdout ?? "").trim();
        if (integrity === "") return { kind: "empty", diagnostics };
        if (!INTEGRITY.test(integrity)) return { kind: "malformed", diagnostics, integrity };
        return { kind: "present", diagnostics, integrity };
    }
    if (NOT_FOUND.test(`${result.stdout ?? ""}\n${result.stderr ?? ""}`)) {
        return { kind: "not_found", diagnostics };
    }
    return { kind: "query_error", diagnostics };
}

export function classifyAttestation(result) {
    const diagnostics = commandDiagnostics(result);
    if (diagnostics.error !== null || diagnostics.signal !== null || diagnostics.status !== 0) {
        return { kind: "query_error", diagnostics };
    }
    const stdout = String(result.stdout ?? "").trim();
    if (stdout === "") return { kind: "malformed", diagnostics };
    let value;
    try {
        value = JSON.parse(stdout);
    } catch {
        return { kind: "malformed", diagnostics };
    }
    if (value === null || (Array.isArray(value) && value.length === 0)) {
        return { kind: "absent", diagnostics };
    }
    if (typeof value === "object" && Object.keys(value).length === 0) {
        return { kind: "absent", diagnostics };
    }
    if (typeof value === "object") return { kind: "present", diagnostics };
    return { kind: "malformed", diagnostics };
}

export class ReleaseBoundaryError extends Error {
    constructor(message, { code = "release_boundary_error", diagnostics = null } = {}) {
        super(message);
        this.name = "ReleaseBoundaryError";
        this.code = code;
        this.diagnostics = diagnostics;
    }
}

export const TRUSTED_PUBLISHING_MIN_NPM = "11.5.1";

function versionAtLeast(actual, minimum) {
    const parse = (value) => String(value ?? "").trim().split(".").map((part) => Number.parseInt(part, 10));
    const a = parse(actual);
    const b = parse(minimum);
    if (a.length < 3 || a.slice(0, 3).some((part) => !Number.isInteger(part))) return false;
    for (let index = 0; index < 3; index += 1) {
        if (a[index] !== b[index]) return a[index] > b[index];
    }
    return true;
}

export function resolvePublishAuth({ env = process.env, npmVersion } = {}) {
    if (typeof env.NODE_AUTH_TOKEN === "string" && env.NODE_AUTH_TOKEN.trim() !== "") {
        return { mode: "token" };
    }
    const hasOidc =
        typeof env.ACTIONS_ID_TOKEN_REQUEST_URL === "string" &&
        env.ACTIONS_ID_TOKEN_REQUEST_URL !== "" &&
        typeof env.ACTIONS_ID_TOKEN_REQUEST_TOKEN === "string" &&
        env.ACTIONS_ID_TOKEN_REQUEST_TOKEN !== "";
    if (!hasOidc) {
        throw new ReleaseBoundaryError(
            "no npm credential: NODE_AUTH_TOKEN is empty and the job has no GitHub OIDC id-token (permissions: id-token: write)",
            { code: "publish_auth_unavailable" },
        );
    }
    if (!versionAtLeast(npmVersion, TRUSTED_PUBLISHING_MIN_NPM)) {
        throw new ReleaseBoundaryError(
            `tokenless trusted publishing needs npm >= ${TRUSTED_PUBLISHING_MIN_NPM}; found ${JSON.stringify(String(npmVersion ?? "").trim())}`,
            { code: "publish_auth_npm_too_old" },
        );
    }
    return { mode: "oidc" };
}

function persistFailure(filePath, { clock } = {}) {
    try {
        return updateStateFile(filePath, "fail", {}, { clock });
    } catch (error) {
        if (error instanceof ReleaseStateError && error.nextState) return error.nextState;
        throw error;
    }
}

function failWithReceipt(filePath, message, code, diagnostics, options) {
    persistFailure(filePath, options);
    throw new ReleaseBoundaryError(message, { code, diagnostics });
}

function registryQueryArgs(packageName, version) {
    return ["view", `${packageName}@${version}`, "dist.integrity"];
}

function sleepSync(milliseconds) {
    if (!Number.isFinite(milliseconds) || milliseconds <= 0) return;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

export function publishRelease(
    { filePath, packageName, version, tarball, localIntegrity },
    {
        run = runNpm,
        sleep = sleepSync,
        clock,
        maxAttempts = 43,
        delayMs = 2_000,
        maxDelayMs = 15_000,
    } = {},
) {
    const state = readState(filePath);
    if (state.localArtifact.integrity !== localIntegrity) {
        throw new ReleaseBoundaryError("local integrity does not match the release receipt artifact", {
            code: "local_integrity_mismatch",
        });
    }
    if (!INTEGRITY.test(localIntegrity)) {
        throw new ReleaseBoundaryError("local integrity must be a sha512 npm integrity value", {
            code: "invalid_local_integrity",
        });
    }

    const initial = classifyRegistryIntegrity(run(registryQueryArgs(packageName, version)));
    if (initial.kind === "present") {
        return updateStateFile(
            filePath,
            "publish",
            { mode: "already_present_matching", remoteIntegrity: initial.integrity },
            { clock },
        );
    }
    if (initial.kind === "malformed" || initial.kind === "empty") {
        return failWithReceipt(
            filePath,
            "npm registry returned an empty or malformed dist.integrity value",
            "registry_integrity_invalid",
            initial.diagnostics,
            { clock },
        );
    }
    if (initial.kind !== "not_found") {
        return failWithReceipt(
            filePath,
            "npm registry integrity query failed before publication",
            "registry_query_failed",
            initial.diagnostics,
            { clock },
        );
    }

    const published = run(["publish", tarball, "--access", "public", "--provenance"]);
    if (published.error !== undefined || published.signal !== null || published.status !== 0) {
        return failWithReceipt(
            filePath,
            "npm publish did not complete successfully",
            "publish_command_failed",
            commandDiagnostics(published),
            { clock },
        );
    }

    updateStateFile(filePath, "publish-command-succeeded", {}, { clock });

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const polled = classifyRegistryIntegrity(run(registryQueryArgs(packageName, version)));
        if (polled.kind === "present") {
            return updateStateFile(
                filePath,
                "publish",
                { mode: "published_now", remoteIntegrity: polled.integrity },
                { clock },
            );
        }
        if (polled.kind === "not_found" && attempt < maxAttempts) {
            sleep(Math.min(delayMs * 2 ** (attempt - 1), maxDelayMs));
            continue;
        }
        if (polled.kind === "not_found") {
            return failWithReceipt(
                filePath,
                "npm publish succeeded but registry propagation timed out; publication remains pending and must not be retried blindly",
                "registry_propagation_timeout",
                polled.diagnostics,
                { clock },
            );
        }
        return failWithReceipt(
            filePath,
            "npm registry integrity query failed after publication; publication remains pending",
            polled.kind === "empty" || polled.kind === "malformed" ? "registry_integrity_invalid" : "registry_query_failed",
            polled.diagnostics,
            { clock },
        );
    }
    return failWithReceipt(
        filePath,
        "npm publish registry verification did not complete",
        "registry_propagation_timeout",
        null,
        { clock },
    );
}

export function verifyAttestation(
    { filePath, packageName, version },
    { run = runNpm, clock } = {},
) {
    const result = run(["view", `${packageName}@${version}`, "dist.attestations", "--json"]);
    const outcome = classifyAttestation(result);
    if (outcome.kind === "query_error" || outcome.kind === "malformed") {
        return failWithReceipt(
            filePath,
            "npm provenance attestation query failed or returned malformed JSON",
            outcome.kind === "malformed" ? "attestation_malformed" : "attestation_query_failed",
            outcome.diagnostics,
            { clock },
        );
    }
    return updateStateFile(
        filePath,
        "attestation",
        { status: outcome.kind === "present" ? "present" : "absent" },
        { clock },
    );
}

/**
 * The command line shared by the release scripts: every option in `required` once, as `--key value` or
 * `--key=value`; the state `run` returns goes to stdout as JSON, a failure to stderr as JSON with exit 1.
 */
export function releaseCli(usage, required, run) {
    const parse = (argv) => {
        const options = {};
        for (let index = 0; index < argv.length; index += 1) {
            const arg = argv[index];
            if (!arg.startsWith("--")) throw new Error(`unexpected argument ${JSON.stringify(arg)}`);
            const name = arg.slice(2);
            const equals = name.indexOf("=");
            const key = equals === -1 ? name : name.slice(0, equals);
            const value = equals === -1 ? argv[++index] : name.slice(equals + 1);
            if (!required.includes(key)) throw new Error(`unknown option --${key}`);
            if (typeof value !== "string" || value.length === 0) throw new Error(`option --${key} requires a value`);
            if (options[key] !== undefined) throw new Error(`option --${key} was repeated`);
            options[key] = value;
        }
        for (const key of required) if (options[key] === undefined) throw new Error(`--${key} is required`);
        return options;
    };
    return (argv = process.argv.slice(2), deps = {}) => {
        try {
            if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
                process.stdout.write(`${usage}\n`);
                return 0;
            }
            process.stdout.write(`${JSON.stringify(run(parse(argv), deps), null, 2)}\n`);
            return 0;
        } catch (error) {
            const body = { error: error instanceof Error ? error.message : String(error), code: error?.code ?? "release_boundary_error" };
            if (error instanceof ReleaseBoundaryError && error.diagnostics !== null) body.diagnostics = error.diagnostics;
            process.stderr.write(`${JSON.stringify(body, null, 2)}\n`);
            return 1;
        }
    };
}
