import { createClockifyClient } from "@apet97/clockify115-sdk";
import { callOperation, operationInputProblems, operations, searchOperations } from "@apet97/clockify115-sdk/operations";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY + CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}
const environment = process.env.CLOCKIFY_BASE_URL;
const client = createClockifyClient({ apiKey, ...(environment && { environment }) });

for (const { name, effect, method, path } of searchOperations("list projects").slice(0, 3)) {
    console.log(`${name} [${effect}] ${method} ${path}`);
}

const create = operations().get("tags.create")!;
console.log("problems:", operationInputProblems(create, { workspaceId, body: {} }));

const projects = await callOperation(client, "projects.list", { workspaceId, query: { page: 1 } });
console.log(`callOperation: ${projects.length} project(s)`);
