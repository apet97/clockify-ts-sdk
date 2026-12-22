import type { createClockifyClient } from "@apet97/clockify115-sdk";
import {
    archiveThenDeleteProject,
    type ArchiveThenDeleteAdapter,
} from "@apet97/clockify115-sdk/ensure";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { projectUpdate } from "@apet97/clockify115-sdk/updates";

type ClockifyClient = ReturnType<typeof createClockifyClient>;

export function projectArchiveThenDeleteAdapter(
    client: ClockifyClient,
): ArchiveThenDeleteAdapter<ClockifyApi.Project> {
    return {
        getCurrent: ({ workspaceId, id }) => client.projects.get({ workspaceId, projectId: id }),
        archive: async ({ workspaceId, id, current }) => {
            // Sends the whole project, so that it stays public and billable if the deletion then fails.
            const body = projectUpdate.body(current, { archived: true });
            await client.projects.update({ workspaceId, projectId: id, ...body });
        },
        delete: async ({ workspaceId, id }) => {
            await client.projects.delete({ workspaceId, projectId: id });
        },
    };
}

export async function deleteProject(
    client: ClockifyClient,
    workspaceId: string,
    projectId: string,
): Promise<void> {
    await archiveThenDeleteProject({
        workspaceId,
        id: projectId,
        adapter: projectArchiveThenDeleteAdapter(client),
    });
}
