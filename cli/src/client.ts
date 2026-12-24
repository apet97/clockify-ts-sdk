import type { createClockifyClient, TimerWarning } from "@apet97/clockify115-sdk";
import type { ClockifyRoutingOptions } from "@apet97/clockify115-sdk/create-client";
import type { Command } from "commander";

import { isMutationCommand } from "./commands/leaf-command.js";
import type { CliConfig } from "./config.js";
import { missingApiKey } from "./config.js";
import type { CredentialStore } from "./credentials.js";
import { UsageError } from "./failure.js";
import { followUpSelectors, followUpText, isStopField, stopCommand } from "./receipt.js";
import { observeWriteTransport } from "./write-outcome.js";

export type ClockifyClient = ReturnType<typeof createClockifyClient>;

export async function buildRoutingOptions(
    region: string | undefined,
    subdomain: string | undefined,
    baseUrl?: string,
): Promise<ClockifyRoutingOptions | undefined> {
    if (region === undefined && subdomain === undefined) return undefined;

    if (baseUrl !== undefined) {
        throw new UsageError(
            "clk115: --region/--subdomain and --base-url configure the same thing two different ways; provide only one of them.",
        );
    }

    const { CLOCKIFY_REGIONAL_PREFIXES, CLOCKIFY_REGIONS, routingFromRegion } = await import("@apet97/clockify115-sdk/create-client");
    return routingFromRegion(region, subdomain, {
        subdomainNeedsRegionalPrefix: (got) =>
            new UsageError(`--subdomain requires --region (got ${JSON.stringify(got)}). Provide one of: ${CLOCKIFY_REGIONAL_PREFIXES.join(", ")}.`),
        unknownRegion: (got) =>
            new UsageError(`Unrecognized Clockify region ${JSON.stringify(got)}. Provide one of ${CLOCKIFY_REGIONS.join(", ")}.`),
    });
}

export function unconfirmedRegionNotice(
    routing: ClockifyRoutingOptions | undefined,
): string | undefined {
    if (routing === undefined || routing.profile === "global" || routing.profile === "developer") return undefined;
    const host =
        routing.profile === "subdomain" ? `${routing.subdomain} (${routing.region})` : routing.profile;
    return `clk115: using the documented "${host}" Clockify profile (https://docs.clockify.me/#section/API-URLs). Only the global and developer profiles have been checked live; drop --region/--subdomain (and CLOCKIFY_REGION/CLOCKIFY_SUBDOMAIN or the rc-file entry) to route to api.clockify.me.`;
}

async function profileApiKey(config: CliConfig, store: (() => CredentialStore) | undefined): Promise<string | undefined> {
    const credentials = await import("./credentials.js");
    return await credentials.storedApiKey(config, store ?? credentials.systemCredentialStore);
}

export function requireHeaderValue(apiKey: string): string {
    try {
        new Headers().set("X-Api-Key", apiKey);
        return apiKey;
    } catch {
        throw new UsageError("The API key has a character that no request header can carry. Provide the key exactly as Clockify shows it.");
    }
}

/** A report can run for minutes, and a general call can be one. These keep the SDK's 180 s for a read. */
const LONG_READS = new Set(["reports", "shared-reports", "audit-log", "api", "operations", "batch"]);
/** The time for a request of every other command, read or write. The SDK sends a read up to three times. */
const REQUEST_SECONDS = 30;

function runsLongReads(command: Command | undefined): boolean {
    let group = command;
    while (group?.parent?.parent) group = group.parent;
    return group !== undefined && LONG_READS.has(group.name());
}

export async function buildClient(
    config: CliConfig,
    command?: Command,
    credentials?: () => CredentialStore,
): Promise<ClockifyClient> {
    const apiKey = config.apiKey ?? (await profileApiKey(config, credentials));
    if (apiKey === undefined) throw missingApiKey(config);
    const transport = command && isMutationCommand(command) ? observeWriteTransport(command) : undefined;
    const { client, routing } = await createRoutedClient(config, requireHeaderValue(apiKey), {
        ...(transport && { fetch: transport }),
        ...(!runsLongReads(command) && { timeoutInSeconds: REQUEST_SECONDS }),
    });
    const notice = unconfirmedRegionNotice(routing);
    if (notice !== undefined) process.stderr.write(`${notice}\n`);
    return client;
}

const offline = (): never => {
    throw new Error("This client only checks its route.");
};

export async function requireRoute(config: CliConfig): Promise<void> {
    await createRoutedClient(config, offline);
}

/** The command that sets what a timer lacks. `clk115 stop` has no option for a custom field. */
function timerRepair(missing: TimerWarning["missing"]): string {
    if (missing.length === 0) return "";
    const it = missing.length > 1 ? "them" : "it";
    return missing.every(isStopField)
        ? ` For your own timer, \`${stopCommand(missing)}\` sets ${it} and stops the timer in one step.`
        : ` Set ${it} with \`clk115 operations call timeEntries.update\`. Send the other fields of the timer too: Clockify clears those that the body leaves out.`;
}

async function createRoutedClient(
    config: CliConfig,
    apiKey: string | (() => string),
    requests: { fetch?: typeof fetch; timeoutInSeconds?: number } = {},
) {
    const routing = await buildRoutingOptions(config.region, config.subdomain, config.baseUrl);
    const { createClockifyClient, writeGuard } = await import("@apet97/clockify115-sdk");
    const options = {
        apiKey,
        allowNonClockifyHttpsHost: false,
        // Every write of every command passes the SDK's plan, settings and role guard before it is sent.
        writePolicy: writeGuard((): ClockifyClient => client, {
            onWarning: (warning, timer) => {
                const text = followUpText(warning + timerRepair(timer?.missing ?? []), { followUp: followUpSelectors(config) });
                process.stderr.write(`warning: ${text}\n`);
            },
        }),
        ...requests,
    };
    const client = routing === undefined
        ? createClockifyClient({ ...options, ...(config.baseUrl !== undefined && { environment: config.baseUrl }) })
        : createClockifyClient({ ...options, routing });
    return { client, routing };
}
