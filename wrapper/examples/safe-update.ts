import { createClockifyClient } from "@apet97/clockify115-sdk";
import { projectUpdate, UnsafeUpdateError } from "@apet97/clockify115-sdk/updates";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
const projectId = process.env.CLOCKIFY_PROJECT_ID;
if (!apiKey || !workspaceId || !projectId) {
    console.error("Set CLOCKIFY_API_KEY, CLOCKIFY_WORKSPACE_ID and CLOCKIFY_PROJECT_ID to run this example.");
    process.exit(1);
}
const environment = process.env.CLOCKIFY_BASE_URL;
const client = createClockifyClient({ apiKey, ...(environment && { environment }) });

try {
    const { changed, entity } = await projectUpdate.apply(client, { workspaceId, projectId }, { note: "Q3" });
    console.log(changed.length > 0 ? `changed ${changed.join(", ")} on ${entity.name}` : "nothing to change");
} catch (error) {
    if (!(error instanceof UnsafeUpdateError)) throw error;
    console.error(`Nothing was sent: ${error.field} of the ${error.entity} could not be read back.`);
    process.exitCode = 1;
}
