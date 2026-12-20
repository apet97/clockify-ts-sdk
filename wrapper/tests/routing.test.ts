import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
    CLOCKIFY_REGIONAL_PREFIXES,
    CLOCKIFY_REGIONS,
    buildServiceBaseUrlOverrides,
    resolveServiceBaseUrl,
    routingFromRegion,
    validateRoutingOptions,
    type ClockifyRegion,
    type ClockifyRoutingOptions,
} from "../internal/routing.js";

const FALLBACK = "https://api.clockify.me/api/v1";

describe("routingFromRegion", () => {
    const errors = {
        subdomainNeedsRegionalPrefix: (region: string | undefined) => new RangeError(`subdomain ${String(region)}`),
        unknownRegion: (region: string | undefined) => new RangeError(`region ${String(region)}`),
    };

    test("lists exactly the regions the routing type has", () => {
        const regions: Record<ClockifyRegion, true> = { global: true, eu: true, us: true, uk: true, au: true, developer: true };
        assert.deepEqual([...CLOCKIFY_REGIONS].sort(), Object.keys(regions).sort());
        assert.deepEqual(
            [...CLOCKIFY_REGIONAL_PREFIXES].sort(),
            CLOCKIFY_REGIONS.filter((region) => region !== "global" && region !== "developer").sort(),
        );
    });

    test("maps a region and a subdomain onto routing options that validate", () => {
        assert.equal(routingFromRegion(undefined, undefined, errors), undefined);
        assert.deepEqual(routingFromRegion("global", undefined, errors), { profile: "global" });
        for (const region of CLOCKIFY_REGIONS.filter((name) => name !== "global")) {
            const routing = routingFromRegion(region, undefined, errors);
            assert.deepEqual(routing, { profile: region });
            assert.doesNotThrow(() => validateRoutingOptions(routing));
        }
        for (const region of CLOCKIFY_REGIONAL_PREFIXES) {
            const routing = routingFromRegion(region, "acme", errors);
            assert.deepEqual(routing, { profile: "subdomain", region, subdomain: "acme" });
            assert.doesNotThrow(() => validateRoutingOptions(routing));
        }
    });

    test("throws the caller's error for a subdomain without a regional prefix or an unknown region", () => {
        assert.throws(() => routingFromRegion(undefined, "acme", errors), new RangeError("subdomain undefined"));
        assert.throws(() => routingFromRegion("global", "acme", errors), new RangeError("subdomain global"));
        assert.throws(() => routingFromRegion("developer", "acme", errors), new RangeError("subdomain developer"));
        assert.throws(() => routingFromRegion("mars", undefined, errors), new RangeError("region mars"));
        assert.throws(() => routingFromRegion("EU", undefined, errors), new RangeError("region EU"));
    });
});

describe("validateRoutingOptions", () => {
    test("accepts undefined (no routing configured)", () => {
        assert.doesNotThrow(() => validateRoutingOptions(undefined));
    });

    test("accepts the global profile", () => {
        assert.doesNotThrow(() => validateRoutingOptions({ profile: "global" }));
    });

    test("rejects an unrecognized profile name at runtime (JS caller, no compiler)", () => {
        assert.throws(
            () => validateRoutingOptions({ profile: "mars" } as unknown as ClockifyRoutingOptions),
            /not a recognized Clockify routing profile/i,
        );
    });

    test("accepts every documented region and subdomain without acknowledgeUnconfirmedRegion", () => {
        for (const profile of ["eu", "us", "uk", "au", "developer"] as const) {
            assert.doesNotThrow(() => validateRoutingOptions({ profile }));
        }
        assert.doesNotThrow(() => validateRoutingOptions({ profile: "subdomain", region: "eu", subdomain: "acme" }));
        assert.deepEqual(buildServiceBaseUrlOverrides({ profile: "eu" }), {
            regular: "https://euc1.clockify.me/api/v1",
            reports: "https://euc1.clockify.me/report/v1",
        });
    });

    test("still accepts the deprecated acknowledgeUnconfirmedRegion: true", () => {
        assert.doesNotThrow(() =>
            validateRoutingOptions({ profile: "eu", acknowledgeUnconfirmedRegion: true }),
        );
    });

    test.each(["eu", "us", "uk", "au", "developer"] as const)(
        "keeps %s in the recognized-region allowlist",
        (profile) => {
            assert.doesNotThrow(() =>
                validateRoutingOptions({ profile, acknowledgeUnconfirmedRegion: true }),
            );
        },
    );

    test("rejects a subdomain profile whose region has no regional prefix (JS caller, no compiler)", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "subdomain",
                    region: "global",
                    subdomain: "acme",
                    acknowledgeUnconfirmedRegion: true,
                } as unknown as ClockifyRoutingOptions),
            /region/i,
        );
    });

    test.each(["toString", "__proto__", "constructor", "valueOf", "hasOwnProperty"])(
        "rejects a subdomain region that is only an inherited prototype key: %s",
        (region) => {
            assert.throws(
                () =>
                    validateRoutingOptions({
                        profile: "subdomain",
                        region,
                        subdomain: "acme",
                        acknowledgeUnconfirmedRegion: true,
                    } as unknown as ClockifyRoutingOptions),
                /has no regional prefix/,
            );
        },
    );

    test.each(["https://proxy.example.com/api/v1?x=", "https://proxy.example.com/api/v1#frag"])(
        "rejects a custom service URL with a query or fragment (it would swallow the operation path): %s",
        (url) => {
            assert.throws(
                () =>
                    validateRoutingOptions({
                        profile: "custom",
                        allowCustomHttpsHosts: true,
                        services: { regular: url },
                    } as unknown as ClockifyRoutingOptions),
                /must not contain a query string or fragment/,
            );
        },
    );

    test("rejects an invalid subdomain label", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "subdomain",
                    region: "eu",
                    subdomain: "Not Valid!",
                    acknowledgeUnconfirmedRegion: true,
                }),
            /subdomain/i,
        );
    });

    test("accepts a valid subdomain profile", () => {
        assert.doesNotThrow(() =>
            validateRoutingOptions({
                profile: "subdomain",
                region: "eu",
                subdomain: "acme-corp",
                acknowledgeUnconfirmedRegion: true,
            }),
        );
    });

    test("rejects a custom profile with a non-HTTPS service URL", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    services: { regular: "http://proxy.example.com/api/v1" },
                    allowCustomHttpsHosts: true,
                }),
            /https/i,
        );
    });

    test("rejects a custom profile with embedded credentials in a service URL", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    services: { regular: "https://user:pass@proxy.example.com/api/v1" },
                    allowCustomHttpsHosts: true,
                }),
            /credentials/i,
        );
    });

    test("accepts a valid custom profile", () => {
        assert.doesNotThrow(() =>
            validateRoutingOptions({
                profile: "custom",
                services: { regular: "https://proxy.example.com/api/v1" },
                allowCustomHttpsHosts: true,
            }),
        );
    });

    test("rejects a custom profile with no services map (plain-JS caller)", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    allowCustomHttpsHosts: true,
                } as unknown as ClockifyRoutingOptions),
            /routing\.services must be an object/,
        );
    });

    test("rejects a custom profile with an empty services map", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    services: {},
                    allowCustomHttpsHosts: true,
                }),
            /at least one Clockify service URL/,
        );
    });

    test("rejects a custom profile whose only service URL is undefined (plain-JS caller)", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    services: { regular: undefined },
                    allowCustomHttpsHosts: true,
                } as unknown as ClockifyRoutingOptions),
            /at least one Clockify service URL/,
        );
    });

    test("accepts HTTP only for loopback custom service URLs", () => {
        assert.doesNotThrow(() =>
            validateRoutingOptions({
                profile: "custom",
                services: { regular: "http://localhost:8080/api/v1" },
                allowCustomHttpsHosts: true,
            }),
        );
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    services: { regular: "ftp://localhost/api/v1" },
                    allowCustomHttpsHosts: true,
                }),
            /must use https:\/\//,
        );
    });

    test("rejects a custom profile whose services map is null", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    allowCustomHttpsHosts: true,
                    services: null,
                } as unknown as ClockifyRoutingOptions),
            /routing\.services must be an object/,
        );
    });

    test("rejects a custom profile whose services map is not an object", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    allowCustomHttpsHosts: true,
                    services: 5,
                } as unknown as ClockifyRoutingOptions),
            /routing\.services must be an object/,
        );
    });

    test("accepts a custom profile naming all three Clockify services", () => {
        assert.doesNotThrow(() =>
            validateRoutingOptions({
                profile: "custom",
                services: {
                    regular: "https://proxy.example.com/api/v1",
                    reports: "https://proxy.example.com/report/v1",
                    audit: "https://proxy.example.com/audit/v1",
                },
                allowCustomHttpsHosts: true,
            }),
        );
    });

    test("rejects a custom profile with an unknown service key (plain-JS typo)", () => {
        assert.throws(
            () =>
                validateRoutingOptions({
                    profile: "custom",
                    services: { report: "https://proxy.example.com/report/v1" },
                    allowCustomHttpsHosts: true,
                } as unknown as ClockifyRoutingOptions),
            /not a Clockify service/,
        );
    });
});

describe("resolveServiceBaseUrl precedence", () => {
    test("no routing configured: falls back to the caller-supplied default", () => {
        assert.equal(resolveServiceBaseUrl("regular", undefined, FALLBACK), FALLBACK);
    });

    test("global profile: falls back to the caller-supplied default (no override)", () => {
        assert.equal(resolveServiceBaseUrl("regular", { profile: "global" }, FALLBACK), FALLBACK);
    });

    test("region profile: overrides regular with the approved regional template", () => {
        const result = resolveServiceBaseUrl(
            "regular",
            { profile: "eu", acknowledgeUnconfirmedRegion: true },
            FALLBACK,
        );
        assert.equal(result, "https://euc1.clockify.me/api/v1");
    });

    test("region profile: overrides reports with the approved regional template", () => {
        const result = resolveServiceBaseUrl(
            "reports",
            { profile: "us", acknowledgeUnconfirmedRegion: true },
            FALLBACK,
        );
        assert.equal(result, "https://use2.clockify.me/report/v1");
    });

    test("region profile: falls back to the default for a service with no regional row (audit)", () => {
        const result = resolveServiceBaseUrl(
            "audit",
            { profile: "eu", acknowledgeUnconfirmedRegion: true },
            FALLBACK,
        );
        assert.equal(result, FALLBACK);
    });

    test("developer profile: overrides regular and reports with the documented developer hosts", () => {
        const routing: ClockifyRoutingOptions = {
            profile: "developer",
            acknowledgeUnconfirmedRegion: true,
        };
        assert.equal(resolveServiceBaseUrl("regular", routing, FALLBACK), "https://developer.clockify.me/api/v1");
        assert.equal(
            resolveServiceBaseUrl("reports", routing, FALLBACK),
            "https://developer.clockify.me/report/v1",
        );
    });

    test("subdomain profile: overrides reports with the subdomain host, regular stays on the region prefix", () => {
        const routing: ClockifyRoutingOptions = {
            profile: "subdomain",
            region: "eu",
            subdomain: "acme",
            acknowledgeUnconfirmedRegion: true,
        };
        assert.equal(resolveServiceBaseUrl("reports", routing, FALLBACK), "https://acme.clockify.me/report/v1");
        assert.equal(resolveServiceBaseUrl("regular", routing, FALLBACK), "https://euc1.clockify.me/api/v1");
    });

    test("custom profile: an explicit per-service URL wins outright over any profile row", () => {
        const routing: ClockifyRoutingOptions = {
            profile: "custom",
            services: { regular: "https://proxy.example.com/api/v1" },
            allowCustomHttpsHosts: true,
        };
        assert.equal(resolveServiceBaseUrl("regular", routing, FALLBACK), "https://proxy.example.com/api/v1");
    });

    test("custom profile: a service missing from the explicit map falls back to the default", () => {
        const routing: ClockifyRoutingOptions = {
            profile: "custom",
            services: { regular: "https://proxy.example.com/api/v1" },
            allowCustomHttpsHosts: true,
        };
        assert.equal(resolveServiceBaseUrl("reports", routing, FALLBACK), FALLBACK);
    });
});

describe("buildServiceBaseUrlOverrides", () => {
    test("undefined routing produces no overrides", () => {
        assert.deepEqual(buildServiceBaseUrlOverrides(undefined), {});
    });

    test("global profile produces no overrides", () => {
        assert.deepEqual(buildServiceBaseUrlOverrides({ profile: "global" }), {});
    });

    test("a region profile overrides only the services it has rows for", () => {
        assert.deepEqual(buildServiceBaseUrlOverrides({ profile: "eu", acknowledgeUnconfirmedRegion: true }), {
            regular: "https://euc1.clockify.me/api/v1",
            reports: "https://euc1.clockify.me/report/v1",
        });
    });

    test("a custom profile naming only regular does not erase reports/audit (no entry for them)", () => {
        const overrides = buildServiceBaseUrlOverrides({
            profile: "custom",
            services: { regular: "https://proxy.example.com/api/v1" },
            allowCustomHttpsHosts: true,
        });
        assert.deepEqual(overrides, { regular: "https://proxy.example.com/api/v1" });
        assert.ok(!("reports" in overrides), "reports must have no entry, not be erased to a fallback");
        assert.ok(!("audit" in overrides), "audit must have no entry, not be erased to a fallback");
    });

    test("subdomain profile overrides only reports, regular stays on the region prefix", () => {
        const overrides = buildServiceBaseUrlOverrides({
            profile: "subdomain",
            region: "eu",
            subdomain: "acme",
            acknowledgeUnconfirmedRegion: true,
        });
        assert.deepEqual(overrides, {
            regular: "https://euc1.clockify.me/api/v1",
            reports: "https://acme.clockify.me/report/v1",
        });
    });
});
