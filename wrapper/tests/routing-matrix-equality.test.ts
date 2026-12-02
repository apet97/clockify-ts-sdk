import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, test } from "vitest";

import { resolveServiceBaseUrl, type ClockifyRegion, type ClockifyService } from "../internal/routing.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const matrix = JSON.parse(fs.readFileSync(path.join(repoRoot, "spec", "surface", "service-routing-matrix.json"), "utf8"));

const REGIONS: readonly Exclude<ClockifyRegion, "global">[] = ["eu", "us", "uk", "au", "developer"];
const SERVICES: readonly ClockifyService[] = ["regular", "reports"];

describe("routing.ts region/subdomain templates match the approved service-routing matrix", () => {
    for (const region of REGIONS) {
        for (const service of SERVICES) {
            test(`${region}.${service}`, () => {
                const row = matrix.profiles[region][service];
                const expectedUrl = row.url ?? row.urlTemplate.replace("{prefix}", regionalPrefix(region));
                const resolved = resolveServiceBaseUrl(
                    service,
                    { profile: region, acknowledgeUnconfirmedRegion: true } as never,
                    "https://unused-fallback.invalid",
                );
                assert.equal(resolved, expectedUrl);
            });
        }
    }

    test("subdomain reports template matches spec/surface/service-routing-matrix.json#/subdomainReportsTemplate", () => {
        const resolved = resolveServiceBaseUrl(
            "reports",
            { profile: "subdomain", region: "eu", subdomain: "acme", acknowledgeUnconfirmedRegion: true },
            "https://unused-fallback.invalid",
        );
        const expected = matrix.subdomainReportsTemplate.urlTemplate.replace("{subdomain}", "acme");
        assert.equal(resolved, expected);
    });

    test("every routable matrix service is present in ClockifyService", () => {
        const unionMembers: Record<ClockifyService, true> = { regular: true, reports: true, audit: true };
        const covered = new Set<string>(Object.keys(unionMembers));
        const profiles = Object.values(matrix.profiles) as Record<string, { url?: string | null }>[];
        const serviceNames = [...new Set(profiles.flatMap((profile) => Object.keys(profile)))];
        assert.ok(serviceNames.length > 0, "matrix declares no services");

        for (const service of serviceNames) {
            if (covered.has(service)) continue;
            const routable = profiles.some(
                (profile) => profile[service] !== undefined && profile[service]?.url !== null,
            );
            assert.equal(
                routable,
                false,
                `matrix service "${service}" is routable but missing from ClockifyService/SERVICES`,
            );
        }
    });

    test("every non-global matrix profile is present in ClockifyRegion", () => {
        const matrixProfiles = Object.keys(matrix.profiles).filter((name) => name !== "global");
        assert.deepEqual([...matrixProfiles].sort(), [...REGIONS].sort());
    });
});

function regionalPrefix(region: Exclude<ClockifyRegion, "global">): string {
    const prefixByRegion: Record<string, string> = { eu: "euc1", us: "use2", uk: "euw2", au: "apse2" };
    return prefixByRegion[region] ?? "";
}
