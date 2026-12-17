import type { Command } from "commander";

import { requireHeaderValue, requireRoute } from "../client.js";
import type { CliConfig, GlobalFlags } from "../config.js";
import { globalFlags, resolveFlags } from "../flags.js";
import { fixedColumns, printObject, printRecords } from "../output.js";

import { rootProgram } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar, Services } from "./types.js";

const DEFAULT_CLOCKIFY_BASE_URL = "https://api.clockify.me/api/v1";
const RECEIPT_KEYS = ["ok", "readiness", "checks", "next"];
const CHECK_KEYS = ["check", "ok", "status", "source", "value", "recovery"];
const MIN_NODE = { major: 22, minor: 13 } as const;
const INSTALL_NODE = `Install Node.js ${MIN_NODE.major}.${MIN_NODE.minor} or newer`;
const MASK_EDGE_CHARS = 4;
const MASK_MIN_HIDDEN_CHARS = 3;

export const registerDoctorCommand: Registrar = (program, services) => {
    leafCommand(program, "doctor", "read")
        .description("Check local CLI configuration without contacting Clockify.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 doctor\n" +
                "  $ clk115 doctor --json\n",
        )
        .action(async function (this: Command) {
            const root = rootProgram(this);
            const flags = globalFlags(root);
            const { mode } = resolveFlags(root);
            const asReceipt = mode === "json" || mode === "ndjson";
            const output = fixedColumns(asReceipt ? RECEIPT_KEYS : CHECK_KEYS, resolveFlags(root));
            const config = services.loadConfig(flags);
            const receipt = await buildDoctorReceipt(config, flags, process.env, services);
            if (asReceipt) {
                printObject(receipt, output);
                return;
            }
            printRecords(
                Object.entries(receipt.checks).map(([check, c]) => ({
                    check,
                    ok: c.ok,
                    status: c.status,
                    source: c.source ?? "",
                    value: c.value ?? "",
                    recovery: c.recovery ?? "",
                })),
                output,
            );
            if (mode === "csv") return;
            const { fields: _fields, ...summary } = output;
            printObject({ ok: receipt.ok, readiness: receipt.readiness }, summary);
            for (const step of receipt.next) console.log(step);
        });
};

interface DoctorCheck {
    ok: boolean;
    status: "present" | "missing" | "supported" | "unsupported" | "default" | "override";
    source?: "flag" | "env" | "rc" | "profile" | "default";
    value?: string;
    recovery?: string;
}

interface DoctorReceipt {
    ok: boolean;
    readiness: "ready_for_status" | "configuration_incomplete" | "runtime_unsupported";
    checks: {
        node: DoctorCheck;
        apiKey: DoctorCheck;
        workspaceId: DoctorCheck;
        baseUrl: DoctorCheck;
        region: DoctorCheck;
        subdomain: DoctorCheck;
    };
    next: string[];
}

type DoctorReadinessState =
    | { readonly kind: "runtime_unsupported"; readonly ok: false }
    | { readonly kind: "configuration_incomplete"; readonly ok: false }
    | { readonly kind: "ready_for_status"; readonly ok: true };

async function acceptsBaseUrl(baseUrl: string): Promise<boolean> {
    try {
        await requireRoute({ baseUrl });
        return true;
    } catch {
        return false;
    }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function presentKey(key: string, source: "env" | "profile", value: string): DoctorCheck {
    try {
        requireHeaderValue(key);
        return { ok: true, status: "present", source, value };
    } catch (err) {
        return { ok: false, status: "present", source, value, recovery: messageOf(err) };
    }
}

async function checkApiKey(config: CliConfig, services: Services): Promise<DoctorCheck> {
    if (isPresent(config.apiKey)) return presentKey(config.apiKey, "env", "configured (redacted)");
    if (config.profile === undefined) {
        return { ok: false, status: "missing", recovery: "Set CLOCKIFY_API_KEY in the process environment, or run `clk115 auth login`." };
    }
    const { storedApiKey, systemCredentialStore } = await import("../credentials.js");
    const login = `Run \`clk115 auth login --profile ${config.profile}\`.`;
    try {
        const key = await storedApiKey(config, services.credentials ?? systemCredentialStore);
        if (key !== undefined) return presentKey(key, "profile", `profile ${config.profile} (redacted)`);
        return { ok: false, status: "missing", source: "profile", recovery: login };
    } catch (err) {
        return { ok: false, status: "missing", source: "profile", recovery: `${messageOf(err)} ${login}` };
    }
}

async function buildDoctorReceipt(
    config: CliConfig,
    flags: GlobalFlags,
    env: NodeJS.ProcessEnv,
    services: Services,
): Promise<DoctorReceipt> {
    const [nodeMajor = 0, nodeMinor = 0] = process.versions.node
        .split(".")
        .map((part) => Number.parseInt(part, 10) || 0);
    const nodeOk = nodeMajor > MIN_NODE.major || (nodeMajor === MIN_NODE.major && nodeMinor >= MIN_NODE.minor);
    const workspaceSource = sourceFor("workspaceId", config, flags, env);
    const baseUrlSource = sourceFor("baseUrl", config, flags, env) ?? "default";
    const regionSource = sourceFor("region", config, flags, env) ?? "default";
    const subdomainSource = sourceFor("subdomain", config, flags, env) ?? "default";
    const apiKey = await checkApiKey(config, services);
    const workspaceOk = isPresent(config.workspaceId);
    const baseUrl = config.baseUrl === undefined
        ? DEFAULT_CLOCKIFY_BASE_URL
        : (await import("@apet97/clockify115-sdk/diagnostics")).clockifyDiagnostics({
              baseUrl: config.baseUrl,
              env: {},
          }).checks.baseUrl.value;
    let routingError: string | undefined;
    let baseUrlOk = true;
    if (config.region !== undefined || config.subdomain !== undefined || config.baseUrl !== undefined) {
        try {
            await requireRoute(config);
        } catch (err) {
            if (config.region !== undefined || config.subdomain !== undefined) {
                routingError = messageOf(err);
                if (config.subdomain) routingError = routingError.replace(JSON.stringify(config.subdomain), '"<redacted>"');
            }
            baseUrlOk = config.baseUrl === undefined || await acceptsBaseUrl(config.baseUrl);
        }
    }
    const regionOk = routingError === undefined;
    const subdomainOk = regionOk;
    const readinessState: DoctorReadinessState = !nodeOk
        ? { kind: "runtime_unsupported", ok: false }
        : apiKey.ok && workspaceOk && regionOk && baseUrlOk
          ? { kind: "ready_for_status", ok: true }
          : { kind: "configuration_incomplete", ok: false };

    return {
        ok: readinessState.ok,
        readiness: readinessState.kind,
        checks: {
            node: {
                ok: nodeOk,
                status: nodeOk ? "supported" : "unsupported",
                value: process.versions.node,
                ...(nodeOk ? {} : { recovery: `${INSTALL_NODE} before using @apet97/clockify115-cli.` }),
            },
            apiKey,
            workspaceId: {
                ok: workspaceOk,
                status: workspaceOk ? "present" : "missing",
                ...(workspaceSource !== undefined ? { source: workspaceSource } : {}),
                ...(config.workspaceId !== undefined ? { value: maskId(config.workspaceId) ?? "" } : {}),
                ...(workspaceOk
                    ? {}
                    : {
                          recovery:
                              "Provide --workspace, set CLOCKIFY_WORKSPACE_ID, or add workspaceId to ~/.clockifyrc.json.",
                      }),
            },
            baseUrl: {
                ok: baseUrlOk,
                status: config.baseUrl ? "override" : "default",
                source: baseUrlSource,
                ...(baseUrl !== undefined && { value: baseUrl }),
                ...(config.baseUrl
                    ? {
                          recovery:
                              !baseUrlOk
                                  ? "The client will reject it. Use a Clockify API URL or loopback URL without credentials, a query or a fragment."
                                  : "Use the default Clockify API base URL for real work; keep overrides for mocks or replay.",
                      }
                    : {}),
            },
            region: {
                ok: regionOk,
                status: config.region ? "override" : "default",
                source: regionSource,
                value: config.region ?? "global",
                ...(routingError !== undefined ? { recovery: routingError } : {}),
            },
            subdomain: {
                ok: subdomainOk,
                status: config.subdomain ? "override" : "default",
                source: subdomainSource,
                ...(config.subdomain !== undefined ? { value: maskId(config.subdomain) ?? "" } : {}),
                ...(routingError !== undefined && isPresent(config.subdomain)
                    ? { recovery: routingError }
                    : {}),
            },
        },
        next: nextSteps({
            nodeOk,
            apiKey,
            workspaceOk,
            hasBaseUrlOverride: isPresent(config.baseUrl),
            baseUrlOk,
            routingError,
        }),
    };
}

function nextSteps(input: {
    nodeOk: boolean;
    apiKey: DoctorCheck;
    workspaceOk: boolean;
    hasBaseUrlOverride: boolean;
    baseUrlOk: boolean;
    routingError: string | undefined;
}): string[] {
    const steps: string[] = [];
    if (!input.nodeOk) steps.push(`${INSTALL_NODE}.`);
    if (!input.apiKey.ok && input.apiKey.recovery !== undefined) steps.push(input.apiKey.recovery);
    if (!input.workspaceOk) steps.push("Set CLOCKIFY_WORKSPACE_ID or pass --workspace.");
    if (input.routingError !== undefined) {
        steps.push(`Fix CLOCKIFY_REGION or --region and CLOCKIFY_SUBDOMAIN or --subdomain: ${input.routingError}`);
    }
    if (!input.baseUrlOk) {
        steps.push("Fix CLOCKIFY_BASE_URL or --base-url: use a Clockify API URL or a loopback URL without credentials, a query or a fragment.");
    } else if (input.hasBaseUrlOverride) {
        steps.push("Confirm CLOCKIFY_BASE_URL or --base-url is intentional before live work.");
    }
    if (steps.length === 0) {
        steps.push("Run `clk115 status` to verify live Clockify access.");
        steps.push("Run `clk115 --json status` when another tool needs a machine-readable receipt.");
    }
    return steps;
}

const SOURCES = {
    workspaceId: { flag: "workspace", env: "CLOCKIFY_WORKSPACE_ID" },
    baseUrl: { flag: "baseUrl", env: "CLOCKIFY_BASE_URL" },
    region: { flag: "region", env: "CLOCKIFY_REGION" },
    subdomain: { flag: "subdomain", env: "CLOCKIFY_SUBDOMAIN" },
} as const;

function sourceFor(
    field: "workspaceId" | "baseUrl" | "region" | "subdomain",
    config: CliConfig,
    flags: GlobalFlags,
    processEnv: NodeJS.ProcessEnv,
): DoctorCheck["source"] | undefined {
    if (!isPresent(config[field])) return undefined;
    const { flag, env } = SOURCES[field];
    if (isPresent(flags[flag])) return "flag";
    return flags.profile === undefined && isPresent(processEnv[env]) ? "env" : "rc";
}

function isPresent(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

function maskId(value: string | undefined): string | undefined {
    if (!value) return undefined;
    if (value.length < 2 * MASK_EDGE_CHARS + MASK_MIN_HIDDEN_CHARS) return "configured";
    return `${value.slice(0, MASK_EDGE_CHARS)}...${value.slice(-MASK_EDGE_CHARS)}`;
}
