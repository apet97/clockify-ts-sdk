import { createClockifyClient, iterAll } from "@apet97/clockify115-sdk";

const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
if (!apiKey || !workspaceId) {
    console.error("Set CLOCKIFY_API_KEY + CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}

const client = createClockifyClient({
    apiKey,
    ...(process.env.CLOCKIFY_BASE_URL ? { environment: process.env.CLOCKIFY_BASE_URL } : {}),
});
const listProjects = client.projects.list.bind(client.projects);

let count = 0;
for await (const project of iterAll(listProjects, { workspaceId }, { pageSize: 50 })) {
    count++;
    console.log(`${project.id} | ${project.name}`);
}
console.log(`Total: ${count} projects.`);
