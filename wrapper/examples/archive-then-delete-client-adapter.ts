import type { createClockifyClient } from "@apet97/clockify115-sdk";
import {
    archiveThenDeleteClient,
    type ArchiveThenDeleteAdapter,
} from "@apet97/clockify115-sdk/ensure";
import type { ClockifyApi, ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";

type ClockifyClient = ReturnType<typeof createClockifyClient>;

export function clientArchiveReplacementBody(
    current: ClockifyApi.Client,
): ClockifyRequestBody<ClockifyApi.UpdateClientsRequest> {
    const body: ClockifyRequestBody<ClockifyApi.UpdateClientsRequest> = {
        name: current.name,
        archived: true,
    };
    for (const key of ["address", "email", "note"] as const) {
        const value = current[key];
        if (typeof value === "string") body[key] = value;
    }
    if (current.ccEmails != null) body.ccEmails = current.ccEmails;
    return body;
}

export function clientArchiveThenDeleteAdapter(
    client: ClockifyClient,
): ArchiveThenDeleteAdapter<ClockifyApi.Client> {
    return {
        getCurrent: ({ workspaceId, id }) =>
            client.clients.get({ workspaceId, clientId: id }),
        archive: async ({ workspaceId, id, current }) => {
            await client.clients.update({
                workspaceId,
                clientId: id,
                body: clientArchiveReplacementBody(current),
            });
        },
        delete: async ({ workspaceId, id }) => {
            await client.clients.delete({ workspaceId, clientId: id });
        },
    };
}

export async function deleteClient(
    client: ClockifyClient,
    workspaceId: string,
    clientId: string,
): Promise<void> {
    await archiveThenDeleteClient({
        workspaceId,
        id: clientId,
        adapter: clientArchiveThenDeleteAdapter(client),
    });
}
