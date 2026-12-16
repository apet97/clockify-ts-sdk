#!/usr/bin/env node
import { pathToFileURL } from "node:url";

import { canonicalRole, registeredCapabilities, roles } from "./generate-capabilities.mjs";
import { roleContext } from "./lib/capability-management.mjs";

export function capabilityEvidence(data, args = []) {
    const [action, label] = args;
    const role = canonicalRole(label);
    const combined = role?.includes("+");
    if (args.length > 2 || (args.length && !data.actions.includes(action)) ||
        (args.length === 2 && !role) || (combined && !data.combinedRows.some(([, actor]) => role === actor))) {
        throw new TypeError("Use node scripts/capability-evidence.mjs [action [role]] with a catalog action and a recorded role or combination.");
    }
    if (!action) {
        const coverage = new Map(data.actions.map((name) => [name, new Set()]));
        for (const [name, actor] of data.rows) coverage.get(name).add(actor);
        const complete = (actors) => roles.every((actor) => actors.has(actor));
        const historical = new Set(data.historical.map(([name]) => name));
        return {
            actions: coverage.size, observations: data.rows.length, combinedObservations: data.combinedRows.length, profiles: data.profiles.length,
            actionsWithAllRoles: [...coverage.values()].filter(complete).length,
            actionsWithSomeRoles: data.actions.filter((name) => {
                const actors = coverage.get(name);
                return actors.size > 0 && !complete(actors);
            }),
            actionsWithHistoricalCasesOnly: data.actions.filter((name) => !coverage.get(name).size && historical.has(name)),
            actionsWithoutObservations: data.actions.filter((name) => !coverage.get(name).size && !historical.has(name)),
            historicalCases: data.historical.length,
        };
    }
    const cases = [];
    for (const [name, actor, profile, entity, status, source, index, , caller, ownerCreationPolicy] of combined ? data.combinedRows : data.rows) {
        if (name !== action || (role && actor !== role)) continue;
        cases.push({
            context: { ...roleContext(actor), ...data.profiles[profile], entity },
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
        derived: data.derived.rules.filter((item) => item.action === action && (!role || item.role === role)),
        settings: {
            relevant: Object.keys(proof.relevant),
            irrelevant: Object.keys(proof.irrelevant),
            untested: proof.untested,
            ...(role && proof.scoped?.[role] && { ignoredForRole: Object.keys(proof.scoped[role]) }),
            ...(proof.mediated && { mediated: proof.mediated, unlocked: Object.keys(proof.unlocked ?? {}) }),
            source: "spec/evidence/capability-settings.json#/actions/" + action,
        },
        cases, historical,
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    console.log(JSON.stringify(capabilityEvidence(registeredCapabilities(), process.argv.slice(2)), null, 2));
}
