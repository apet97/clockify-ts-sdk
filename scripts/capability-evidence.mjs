#!/usr/bin/env node
// Read-only. node scripts/capability-evidence.mjs [action [role]]
// This view contains the same redacted settings and entity facts as the SDK.
import { pathToFileURL } from "node:url";

import { registeredCapabilities, roles } from "./generate-capabilities.mjs";

export function capabilityEvidence(data, args = []) {
    const [action, role] = args;
    if (args.length > 2 || (args.length && !data.actions.includes(action)) ||
        (args.length === 2 && !roles.includes(role))) {
        throw new TypeError("Use node scripts/capability-evidence.mjs [action [role]] with a catalog action and a known role.");
    }
    if (!action) {
        const coverage = new Map(data.actions.map((name) => [name, new Set()]));
        for (const [name, actor] of data.rows) coverage.get(name).add(actor);
        const historical = new Set(data.historical.map(([name]) => name));
        return {
            actions: coverage.size, observations: data.rows.length, profiles: data.profiles.length,
            actionsWithAllRoles: [...coverage.values()].filter((actors) => actors.size === roles.length).length,
            actionsWithSomeRoles: data.actions.filter((name) => {
                const { size } = coverage.get(name);
                return size > 0 && size < roles.length;
            }),
            actionsWithHistoricalCasesOnly: data.actions.filter((name) => !coverage.get(name).size && historical.has(name)),
            actionsWithoutObservations: data.actions.filter((name) => !coverage.get(name).size && !historical.has(name)),
            historicalCases: data.historical.length,
        };
    }
    const cases = [];
    for (const [name, actor, profile, entity, status, source, index, , caller, ownerCreationPolicy] of data.rows) {
        if (name !== action || (role && actor !== role)) continue;
        cases.push({
            context: { role: actor, ...data.profiles[profile], entity },
            status, source: data.sources[source] + "#rows/" + index,
            ...(caller !== undefined && { callerSettingsSource: data.sources[source] + "#rows/" + caller, ownerCreationPolicy }),
        });
    }
    const historical = [];
    for (const [name, profile, scenario, statuses] of data.historical) {
        if (name !== action) continue;
        for (const [offset, actor] of roles.entries()) {
            const status = statuses[offset];
            if ((role && actor !== role) || status == null) continue;
            historical.push({
                context: { role: actor, plan: data.plan, tokenType: "apiKey", region: "global", historical: { profile, case: scenario } },
                status: status === 403 ? "restricted" : "supported",
                source: "spec/evidence/role-access-matrix.json#" + [profile, actor, scenario].join("/"),
            });
        }
    }
    const proof = data.settings.actions[action];
    return {
        action,
        plan: data.plans.requirements[action],
        roleLimit: data.roleLimits[action],
        creationPolicy: data.creation[action],
        settings: {
            relevant: Object.keys(proof.relevant),
            irrelevant: Object.keys(proof.irrelevant),
            untested: proof.untested,
            source: "spec/evidence/capability-settings.json#/actions/" + action,
        },
        cases, historical,
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    console.log(JSON.stringify(capabilityEvidence(registeredCapabilities(), process.argv.slice(2)), null, 2));
}
