import { createClockifyClient, paginatedList } from "@apet97/clockify115-sdk";

async function main(): Promise<void> {
    const client = createClockifyClient();
    const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID!;

    const allProjects = paginatedList(
        client.projects.list.bind(client.projects),
        { workspaceId },
        { pageSize: 50 },
    );

    for await (const project of allProjects) {
        console.log(project.name);
    }

    const first100 = await allProjects.toArray({ limit: 100 });
    console.log(`first ${first100.length} projects`);

    for await (const page of allProjects.pages()) {
        console.log(`page ${page.page}: ${page.items.length} items (more: ${page.hasNextPage})`);
        if (!page.hasNextPage) break;
    }
}

main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
