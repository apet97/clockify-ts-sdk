import { LOOPBACK_HOSTS } from "./authenticated-boundary-fetch.js";
import { isValidSubdomainLabel } from "./subdomain-label.js";

/** A Clockify service family with at least one live-proven operation
 *  routed to it. "pto" is intentionally excluded: the approved routing
 *  matrix confirms zero operations resolve there (dead/speculative host). */
export type ClockifyService = "regular" | "reports" | "audit";

/** A regional prefix with an approved (though not yet live-confirmed)
 *  routing template -- the set a workspace subdomain can attach to. */
type ClockifyRegionalPrefix = "eu" | "us" | "uk" | "au";

/** Every profile documented by Clockify. Only `"global"` is live-confirmed;
 *  every other value requires `acknowledgeUnconfirmedRegion: true`. */
export type ClockifyRegion = "global" | ClockifyRegionalPrefix | "developer";

export type ClockifyServiceBaseUrls = { readonly [K in ClockifyService]?: string };

export type ClockifyRoutingOptions =
    | { readonly profile: "global" }
    | {
          readonly profile: Exclude<ClockifyRegion, "global">;
          /** Required: this profile is documented but not yet live-confirmed
           *  against a real regional/subdomain workspace. See
           *  `docs/service-routing-matrix.json` `nonGoals`. */
          readonly acknowledgeUnconfirmedRegion: true;
      }
    | {
          readonly profile: "subdomain";
          readonly region: ClockifyRegionalPrefix;
          readonly subdomain: string;
          readonly acknowledgeUnconfirmedRegion: true;
      }
    | {
          readonly profile: "custom";
          readonly services: ClockifyServiceBaseUrls;
          readonly allowCustomHttpsHosts: true;
      };

const REGIONAL_PREFIX_HOST: Readonly<Record<ClockifyRegionalPrefix, string>> = {
    eu: "euc1",
    us: "use2",
    uk: "euw2",
    au: "apse2",
};

/** Hand-written copy of `docs/service-routing-matrix.json`'s approved
 *  `profiles.<region>.{regular,reports}` rows (`audit`/`pto` are null for
 *  every non-global profile, so they are omitted here -- absence means
 *  "no override", not "unsupported service"). */
function regionalServiceUrl(service: ClockifyService, region: ClockifyRegion): string | undefined {
    if (region === "global") return undefined;
    if (region === "developer") {
        if (service === "regular") return "https://developer.clockify.me/api/v1";
        if (service === "reports") return "https://developer.clockify.me/report/v1";
        return undefined;
    }
    const prefix = REGIONAL_PREFIX_HOST[region];
    if (service === "regular") return `https://${prefix}.clockify.me/api/v1`;
    if (service === "reports") return `https://${prefix}.clockify.me/report/v1`;
    return undefined;
}

export function validateRoutingOptions(routing: ClockifyRoutingOptions | undefined): void {
    if (routing === undefined) return;

    const raw = routing as Record<string, unknown>;

    const profile = routing.profile;

    if (profile === "global") return;

    if (profile === "custom") {
        if (raw.allowCustomHttpsHosts !== true) {
            throw new TypeError(
                "createClockifyClient: routing.allowCustomHttpsHosts must be true to use a custom service map.",
            );
        }
        if (raw.services == null || typeof raw.services !== "object") {
            throw new TypeError(
                "createClockifyClient: routing.services must be an object naming at least one Clockify service (regular, reports, or audit) for a custom profile.",
            );
        }
        const services = Object.entries(routing.services) as Array<[string, string | undefined]>;
        let definedServiceCount = 0;
        for (const [service, url] of services) {
            if (service !== "regular" && service !== "reports" && service !== "audit") {
                throw new TypeError(
                    `createClockifyClient: routing.services.${service} is not a Clockify service (expected regular, reports, or audit).`,
                );
            }
            if (url === undefined) continue;
            definedServiceCount += 1;
            let parsed: URL;
            try {
                parsed = new URL(url);
            } catch {
                throw new TypeError(
                    `createClockifyClient: routing.services.${service} is not a parseable absolute URL.`,
                );
            }
            const isLoopback =
                LOOPBACK_HOSTS.has(parsed.hostname) ||
                LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
            const allowedProtocol =
                parsed.protocol === "https:" || (isLoopback && parsed.protocol === "http:");
            if (!allowedProtocol) {
                throw new TypeError(
                    `createClockifyClient: routing.services.${service} must use https:// (or http:// on a loopback host for testing); got ${parsed.protocol}`,
                );
            }
            if (parsed.username || parsed.password) {
                throw new TypeError(
                    `createClockifyClient: routing.services.${service} must not embed credentials in the URL.`,
                );
            }
            if (hasQueryOrFragment(url, parsed)) {
                throw new TypeError(
                    `createClockifyClient: routing.services.${service} must not contain a query string or fragment; operation paths are appended to it.`,
                );
            }
        }
        if (definedServiceCount === 0) {
            throw new TypeError(
                "createClockifyClient: routing.services must name at least one Clockify service URL (regular, reports, or audit) for a custom profile.",
            );
        }
        return;
    }

    if (profile === "subdomain") {
        const region = (routing as { region?: unknown }).region;
        if (typeof region !== "string" || !Object.hasOwn(REGIONAL_PREFIX_HOST, region)) {
            throw new TypeError(
                `createClockifyClient: routing.region ${JSON.stringify(region)} has no regional prefix for a subdomain profile to attach to (expected one of ${Object.keys(REGIONAL_PREFIX_HOST).join(", ")}).`,
            );
        }
        if (raw.acknowledgeUnconfirmedRegion !== true) {
            throw new TypeError(
                "createClockifyClient: routing.acknowledgeUnconfirmedRegion must be true -- subdomain routing is documented but not yet live-confirmed.",
            );
        }
        if (!isValidSubdomainLabel(routing.subdomain)) {
            throw new TypeError(
                `createClockifyClient: routing.subdomain ${JSON.stringify(routing.subdomain)} is not a valid Clockify workspace-subdomain label.`,
            );
        }
        return;
    }

    const knownRegions: readonly string[] = ["global", "eu", "us", "uk", "au", "developer"];
    if (!knownRegions.includes(profile)) {
        throw new TypeError(
            `createClockifyClient: routing.profile ${JSON.stringify(profile)} is not a recognized Clockify routing profile (expected one of ${knownRegions.join(", ")}, "subdomain", or "custom").`,
        );
    }
    if (raw.acknowledgeUnconfirmedRegion !== true) {
        throw new TypeError(
            `createClockifyClient: routing.acknowledgeUnconfirmedRegion must be true to select the ${JSON.stringify(profile)} profile -- it is documented but not yet live-confirmed. See docs/service-routing-matrix.json.`,
        );
    }
}

const ALL_SERVICES: readonly ClockifyService[] = ["regular", "reports", "audit"];

function resolveServiceOverride(
    service: ClockifyService,
    routing: ClockifyRoutingOptions | undefined,
): string | undefined {
    if (routing === undefined || routing.profile === "global") return undefined;

    if (routing.profile === "custom") {
        return routing.services[service];
    }

    if (routing.profile === "subdomain") {
        if (service === "reports") return `https://${routing.subdomain}.clockify.me/report/v1`;
        return regionalServiceUrl(service, routing.region);
    }

    return regionalServiceUrl(service, routing.profile);
}

export function resolveServiceBaseUrl(
    service: ClockifyService,
    routing: ClockifyRoutingOptions | undefined,
    fallbackUrl: string,
): string {
    return resolveServiceOverride(service, routing) ?? fallbackUrl;
}

export function buildServiceBaseUrlOverrides(
    routing: ClockifyRoutingOptions | undefined,
): Partial<Record<ClockifyService, string>> {
    const overrides: Partial<Record<ClockifyService, string>> = {};
    for (const service of ALL_SERVICES) {
        const override = resolveServiceOverride(service, routing);
        if (override !== undefined) overrides[service] = override;
    }
    return overrides;
}

/**
 * A base URL with `?` or `#` silently swallows every appended operation path
 * (`…/api/v1?/workspaces/w/tags/t1` is pathname `/api/v1`), so a request goes
 * to the wrong endpoint on the right host. `URL.search`/`hash` are empty for a
 * bare trailing `?`/`#`, hence the raw-string check too.
 */
export function hasQueryOrFragment(raw: string, parsed: URL): boolean {
    return parsed.search !== "" || parsed.hash !== "" || raw.includes("?") || raw.includes("#");
}
