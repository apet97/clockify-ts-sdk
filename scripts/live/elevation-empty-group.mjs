import { parseId } from "@apet97/clockify115-sdk/domain";

const valid = (id) => typeof id === "string" && /^[0-9a-f]{24}$/.test(id);
/**
 * Runs `execute` with an empty, one-run group, which gives a positive selection to APIs that don't accept empty
 * filters. Never adds, removes or notifies a person.
 */
export async function withEmptyGroup(ctx, execute) {
    const { clients, workspaceId, prefix, mark, last } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const name = prefix + "nobody";
    const read = async () => {
        mark("group-inventory");
        const data = await owner.userGroups.list({ name, includeTeamManagers: true, "page-size": 200 });
        if (!Array.isArray(data) || data.length >= 200 || last().lastPage === false) throw new Error("group_page_incomplete");
        return data;
    };
    const previous = await read();
    if (previous.some((item) => item.name === name)) throw new Error("group_exists");
    mark("group-setup");
    const group = await owner.userGroups.create({ name });
    const groupId = group?.id;
    if (!valid(groupId) || group.workspaceId !== workspaceId || group.name !== name ||
        previous.some((item) => item.id === groupId)) throw new Error("unexpected_group");
    async function verify() {
        const matches = (await read()).filter((item) => item.id === groupId && item.name === name);
        const found = matches[0];
        if (matches.length !== 1 || found.workspaceId !== workspaceId || !Array.isArray(found.userIds) ||
            found.userIds.length || found.teamManagers?.length) throw new Error("unconfirmed_empty_group");
        last().observed = "confirmed-empty-group";
    }
    await verify();
    try {
        return await execute({ groupId: parseId("group", groupId), verify });
    } finally {
        await verify();
        mark("group-cleanup");
        await owner.userGroups.delete({ groupId });
        if ((await read()).some((item) => item.id === groupId || item.name === name)) throw new Error("group_cleanup_failed");
        last().observed = "verified-group-absence";
    }
}
