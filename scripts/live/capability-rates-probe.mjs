import { pathToFileURL } from "node:url";

import {
    checkLeftovers, checkListeners, closeSettings, createAttempts, eventually, identifyRoles, isId, parseFlags, parseRoles, runProbe,
} from "./capability-probe.mjs";
import { failRun } from "./elevation.mjs";

const rateActions = [
    { action: "workspaces.updateBillableRate", field: "hourlyRate", user: false },
    { action: "workspaces.updateCostRate", field: "costRate", user: false },
    { action: "workspaces.updateUserHourlyRate", field: "hourlyRate", user: true },
    { action: "workspaces.updateUserCostRate", field: "costRate", user: true },
];

export function ratesArguments(args, ambient = process.env) {
    const flags = parseFlags(args, { values: ["roles", "target", "amount"] });
    const roles = parseRoles(flags.roles);
    if (flags.roles === undefined && ambient.ADMIN_CLOCKIFY_API_KEY?.trim()) roles.splice(1, 0, "admin");
    const amount = Number(flags.amount ?? 1234);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 100000) throw new Error("invalid_probe_arguments");
    return { roles, amount, target: flags.target ?? "TEST DEAC USER" };
}

export async function probeRates(ctx, writer, { roles, amount, target }) {
    const { clients, workspaceId, workspace, mark, last } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    if (workspace.workspaceSettings.isCostRateActive !== true) throw new Error("cost_rates_not_active");
    await checkListeners(ctx);
    const { ids } = await identifyRoles(ctx, writer, roles);

    async function readUser(userId) {
        mark("rates-user-read");
        const users = await owner.users.list({ name: target, status: "ALL", memberships: "WORKSPACE", "include-roles": true, "page-size": 200 });
        last().response = null;
        const matches = users.filter((user) => userId ? user.id === userId : user.name === target);
        const user = matches[0];
        const membership = user?.memberships?.filter((item) => item.targetId === workspaceId && item.membershipType === "WORKSPACE");
        if (matches.length !== 1 || !isId(user.id) || Object.values(ids).includes(user.id) || !Array.isArray(user.roles) ||
            user.roles.length || membership?.length !== 1) throw new Error("unconfirmed_rate_target");
        return { id: user.id, ...membership[0] };
    }
    async function readWorkspace() {
        mark("rates-workspace-read");
        const current = await owner.workspaces.get();
        if (current.id !== workspaceId || current.workspaceSettings?.isCostRateActive !== true) throw new Error("cost_rates_not_active");
        return current;
    }
    const userId = (await readUser()).id;
    const read = async ({ user, field }) => (await (user ? readUser(userId) : readWorkspace()))[field] ?? null;
    const originals = new Map();
    for (const item of rateActions) originals.set(item, await read(item));

    const { attempt, promote } = createAttempts(ctx, writer);
    const skipped = [];
    for (const item of rateActions) {
        const { action, field, user } = item;
        const original = originals.get(item);
        if (!Number.isSafeInteger(original?.amount)) {
            skipped.push(action);
            console.info("Skipped", action, "because the current rate is not set and no API route can unset it");
            continue;
        }
        const matches = (rate) => rate?.amount === original.amount && rate.currency === original.currency;
        const body = (value) => ({
            ...(user && { userId }), amount: value,
            ...(!user && field === "hourlyRate" && original.currency && { currency: original.currency }),
        });
        const trial = amount === original.amount ? amount + 1 : amount;
        for (const role of roles) {
            let tried;
            try {
                tried = await attempt(role, action, user ? { subject: "other" } : {}, body(trial));
                if (tried.ok) await eventually(() => read(item), (rate) => rate?.amount === trial, "rate_change_unconfirmed");
            } finally {
                if (!tried || tried.ok || !matches(await read(item))) {
                    mark("rates-restore");
                    await writer.send(ctx, "owner", action, body(original.amount));
                }
                await eventually(() => read(item), matches, "rate_not_restored");
                last().observed = "original-rate-confirmed";
            }
        }
    }
    for (const item of rateActions) {
        const original = originals.get(item), current = await read(item);
        if (current?.amount !== original?.amount || current?.currency !== original?.currency) throw new Error("rate_not_restored");
    }
    await checkLeftovers(ctx, Object.values(ids));
    await closeSettings(ctx);
    return { ...promote(), skipped };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const options = ratesArguments(process.argv.slice(2));
        await runProbe("rates", probeRates, options);
    } catch (error) {
        failRun(error);
    }
}
