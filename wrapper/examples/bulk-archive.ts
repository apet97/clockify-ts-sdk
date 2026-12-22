import { createClockifyClient, iterAll, mapBounded } from "@apet97/clockify115-sdk";
import { projectUpdate } from "@apet97/clockify115-sdk/updates";

const apiKeyEnv = process.env.CLOCKIFY_API_KEY;
const workspaceIdEnv = process.env.CLOCKIFY_WORKSPACE_ID;
const apply = process.argv.includes("--apply");
const CONCURRENCY = 4;

if (!apiKeyEnv || !workspaceIdEnv) {
    console.error("Set CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID to run this example.");
    process.exit(1);
}
const apiKey: string = apiKeyEnv;
const workspaceId: string = workspaceIdEnv;

const client = createClockifyClient({
    apiKey,
    ...(process.env.CLOCKIFY_BASE_URL ? { environment: process.env.CLOCKIFY_BASE_URL } : {}),
});

const listProjects = client.projects.list.bind(client.projects);
const ids: string[] = [];
for await (const project of iterAll(listProjects, { workspaceId, archived: false })) {
    if (project.id != null) ids.push(project.id);
}
console.log(
    `Found ${ids.length} non-archived projects (${apply ? "APPLY" : "DRY RUN"}, concurrency=${CONCURRENCY})`,
);

const { ok, failures } = await mapBounded(
    ids,
    async (projectId) => {
        if (apply) {
            // `client.projects.update` with `archived` alone would also make a public project private and a billable one non-billable.
            await projectUpdate.apply(client, { workspaceId, projectId }, { archived: true }, { maxRetries: 1 });
        }
        return projectId;
    },
    { concurrency: CONCURRENCY },
);

console.log(`${apply ? "Archived" : "Would archive"}: ${ok.length}; failed: ${failures.length}`);
for (const f of failures) console.log(`  ${f.item}: ${String(f.error)}`);
if (failures.length > 0 && process.argv.includes("--fail-on-error")) process.exitCode = 1;
