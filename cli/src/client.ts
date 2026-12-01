import type { createClockifyClient } from "clockify-sdk-ts-115";
import type { ClockifyRegion, ClockifyRoutingOptions } from "clockify-sdk-ts-115/create-client";
import type { Command } from "commander";

import { isMutationCommand } from "./commands/leaf-command.js";
import type { CliConfig } from "./config.js";
import { missingApiKey } from "./config.js";
import type { CredentialStore } from "./credentials.js";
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
        throw new Error(
            "clk115: --region/--subdomain and --base-url configure the same thing two different ways; provide only one of them.",
        );
    }

    if (subdomain !== undefined) {
        if (region === undefined || !(REGIONAL_PREFIXES as readonly string[]).includes(region)) {
            throw new Error(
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
        throw new Error(
            `Unrecognized Clockify region ${JSON.stringify(region)}. Provide one of ${KNOWN_REGIONS.join(", ")}.`,
        );
    }
    return {
        profile: region as Exclude<ClockifyRegion, "global">,
        acknowledgeUnconfirmedRegion: true,
    };
}

/**
 * Describe the routing the CLI resolved when it is not the live-confirmed
 * `global` profile. `buildRoutingOptions` supplies
 * `acknowledgeUnconfirmedRegion` on the operator's behalf, and `region` can
 * arrive from `~/.clockifyrc.json` or `CLOCKIFY_REGION` rather than an
 * explicit `--region`, so without this line a shared config could send
 * authenticated traffic to an unproven host with nothing on the record.
 * Returns `undefined` for `global` and for unrouted defaults.
 */
export function unconfirmedRegionNotice(
    routing: ClockifyRoutingOptions | undefined,
): string | undefined {
    if (routing === undefined || routing.profile === "global") return undefined;
    const host =
        routing.profile === "subdomain" ? `${routing.subdomain} (${routing.region})` : routing.profile;
    return `clk115: using the unconfirmed "${host}" Clockify profile. Only the global profile is live-confirmed; drop --region/--subdomain (and CLOCKIFY_REGION/CLOCKIFY_SUBDOMAIN or the rc-file entry) to route to api.clockify.me.`;
}

async function profileApiKey(config: CliConfig, store: (() => CredentialStore) | undefined): Promise<string | undefined> {
    if (config.profile === undefined) return undefined;
    const credentials = await import("./credentials.js");
    return await credentials.storedApiKey(config, store ?? credentials.systemCredentialStore);
}

export async function buildClient(
    config: CliConfig,
    command?: Command,
    credentials?: () => CredentialStore,
): Promise<ClockifyClient> {
    const apiKey = config.apiKey ?? (await profileApiKey(config, credentials));
    if (apiKey === undefined) throw missingApiKey(config);
    const transport = command && isMutationCommand(command) ? observeWriteTransport(command) : undefined;
    const { client, routing } = await createRoutedClient(config, apiKey, transport);
    const notice = unconfirmedRegionNotice(routing);
    if (notice !== undefined) process.stderr.write(`${notice}\n`);
    return client;
}

export async function createRoutedClient(
    config: CliConfig,
    apiKey: string | (() => string),
    transport?: typeof fetch,
) {
    const routing = buildRoutingOptions(config.region, config.subdomain, config.baseUrl);
    const { createClockifyClient } = await import("clockify-sdk-ts-115");
    // Strict by default: createClockifyClient enforces the Clockify host
    // allowlist (official Clockify API hosts + loopback) on `--base-url`
    // / CLOCKIFY_BASE_URL, so an arbitrary host is rejected with a clear
    // message rather than silently sending the API key off-host. `routing`
    // and `baseUrl` are mutually exclusive at the type level, so build
    // whichever arm applies rather than spreading both into one literal.
    const options = { apiKey, allowNonClockifyHttpsHost: false, ...(transport && { fetch: transport }) };
    const client = routing === undefined
        ? createClockifyClient({ ...options, ...(config.baseUrl !== undefined && { environment: config.baseUrl }) })
        : createClockifyClient({ ...options, routing });
    return { client, routing };
}
