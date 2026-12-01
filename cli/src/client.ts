import type { createClockifyClient } from "clockify-sdk-ts-115";
import type { ClockifyRegion, ClockifyRoutingOptions } from "clockify-sdk-ts-115/create-client";
import type { Command } from "commander";

import { isMutationCommand } from "./commands/leaf-command.js";
import type { CliConfig } from "./config.js";
import { missingApiKey } from "./config.js";
import type { CredentialStore } from "./credentials.js";
import { UsageError } from "./failure.js";
import { observeWriteTransport } from "./write-outcome.js";

export type ClockifyClient = ReturnType<typeof createClockifyClient>;

export const REGIONAL_PREFIXES = ["eu", "us", "uk", "au"] as const;
export const KNOWN_REGIONS = ["global", ...REGIONAL_PREFIXES, "developer"] as const;

export function buildRoutingOptions(
    region: string | undefined,
    subdomain: string | undefined,
    baseUrl?: string,
): ClockifyRoutingOptions | undefined {
    if (region === undefined && subdomain === undefined) return undefined;

    if (baseUrl !== undefined) {
        throw new UsageError(
            "clk115: --region/--subdomain and --base-url configure the same thing two different ways; provide only one of them.",
        );
    }

    if (subdomain !== undefined) {
        if (region === undefined || !(REGIONAL_PREFIXES as readonly string[]).includes(region)) {
            throw new UsageError(
                `--subdomain requires --region (got ${JSON.stringify(region)}). Provide one of: ${REGIONAL_PREFIXES.join(", ")}.`,
            );
        }
        return {
            profile: "subdomain",
            region: region as (typeof REGIONAL_PREFIXES)[number],
            subdomain,
            acknowledgeUnconfirmedRegion: true,
        };
    }

    if (region === "global") return { profile: "global" };

    if (region === undefined || !(KNOWN_REGIONS as readonly string[]).includes(region)) {
        throw new UsageError(
            `Unrecognized Clockify region ${JSON.stringify(region)}. Provide one of ${KNOWN_REGIONS.join(", ")}.`,
        );
    }
    return {
        profile: region as Exclude<ClockifyRegion, "global">,
        acknowledgeUnconfirmedRegion: true,
    };
}

export function unconfirmedRegionNotice(
    routing: ClockifyRoutingOptions | undefined,
): string | undefined {
    if (routing === undefined || routing.profile === "global") return undefined;
    const host =
        routing.profile === "subdomain" ? `${routing.subdomain} (${routing.region})` : routing.profile;
    return `clk115: using the unconfirmed "${host}" Clockify profile. Only the global profile is live-confirmed; drop --region/--subdomain (and CLOCKIFY_REGION/CLOCKIFY_SUBDOMAIN or the rc-file entry) to route to api.clockify.me.`;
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

export async function buildClient(
    config: CliConfig,
    command?: Command,
    credentials?: () => CredentialStore,
): Promise<ClockifyClient> {
    const apiKey = config.apiKey ?? (await profileApiKey(config, credentials));
    if (apiKey === undefined) throw missingApiKey(config);
    const transport = command && isMutationCommand(command) ? observeWriteTransport(command) : undefined;
    const { client, routing } = await createRoutedClient(config, requireHeaderValue(apiKey), transport);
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

async function createRoutedClient(
    config: CliConfig,
    apiKey: string | (() => string),
    transport?: typeof fetch,
) {
    const routing = buildRoutingOptions(config.region, config.subdomain, config.baseUrl);
    const { createClockifyClient } = await import("clockify-sdk-ts-115");
    const options = { apiKey, allowNonClockifyHttpsHost: false, ...(transport && { fetch: transport }) };
    const client = routing === undefined
        ? createClockifyClient({ ...options, ...(config.baseUrl !== undefined && { environment: config.baseUrl }) })
        : createClockifyClient({ ...options, routing });
    return { client, routing };
}
