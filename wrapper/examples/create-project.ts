import { createClockifyClient, ClockifyApiError } from "@apet97/clockify115-sdk";
import { projectUpdate } from "@apet97/clockify115-sdk/updates";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY + CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}

const client = createClockifyClient({ apiKey });

const name = `sdk-example-${Date.now()}`;

try {
    const created = await client.projects.create({
        workspaceId,
        name,
        isPublic: false,
    });
    if (created.id == null) throw new Error("no project id returned");
    console.log(`Created project ${created.id} (${created.name})`);

    // An update resets the visibility and the billing of a project that it leaves out. projectUpdate sends the stored values too.
    await projectUpdate.apply(client, { workspaceId, projectId: created.id }, { archived: true });
    console.log("Archived");

    await client.projects.delete({
        workspaceId,
        projectId: created.id,
    });
    console.log(`Deleted project ${created.id}`);
} catch (err) {
    if (err instanceof ClockifyApiError) {
        console.error(`Clockify API failed [${err.statusCode}]:`, err.body);
    } else {
        console.error("Unexpected error:", err);
    }
    process.exit(1);
}
