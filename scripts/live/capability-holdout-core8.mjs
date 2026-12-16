import { projectState, withProject } from "./capability-entities.mjs";
import { probeTimeOff } from "./capability-approvals-timeoff-probe.mjs";
import { checkLeftovers, createClaims, createWriter, identifyRoles } from "./capability-probe.mjs";
import { probeRates } from "./capability-rates-probe.mjs";
import { roleNames } from "./elevation.mjs";

async function probeProjectFields(ctx) {
    const { clients, workspaceId, probe, last } = ctx;
    for (const visibility of ["public", "private"]) {
        for (const archived of [false, true]) {
            const suffix = "fields-" + visibility + (archived ? "-closed" : "-open");
            await withProject(ctx, suffix, visibility, archived, [], async ({ ref }) => {
                for (const role of roleNames) {
                    await probe(role, "customFields.listForProject", projectState(role, visibility, archived), () =>
                        clients[role].workspace(workspaceId).customFields.listForProject({ ...ref, "page-size": 50 }));
                    if (last().status < 300) last().response = null;
                }
            });
        }
    }
}

export async function probeCore8(ctx, { fields }) {
    const writer = createWriter();
    const roles = [...roleNames];
    ctx.setGuard(writer.beforeRequest);
    const rates = await probeRates(ctx, writer, { roles, amount: 1234, target: "TEST DEAC USER" });
    const timeOff = await probeTimeOff(ctx, writer, { roles, decisions: ["APPROVED"], restorabilityOnly: false });
    console.info("Core8 observations", { rates, timeOff });
    if (rates.skipped.length) throw new Error("incomplete_core8_capture");
    if (!fields) return;
    const { ids, users } = await identifyRoles(ctx, writer, roles);
    ctx.setGuard(undefined);
    await probeProjectFields({ ...ctx, ids, owner: ctx.clients.owner.workspace(ctx.workspaceId), claim: createClaims(ctx, users) });
    await checkLeftovers(ctx, Object.values(ids));
}
