#!/usr/bin/env node
import { fileURLToPath } from "node:url";

import { createMockClockifyServer } from "../testkit/mock-clockify-server.mjs";
export * from "../testkit/mock-clockify-server.mjs";

async function main() {
    const port = Number(process.env.CLOCKIFY_MOCK_PORT ?? 45881);
    const role = process.env.CLOCKIFY_MOCK_ROLE?.trim();
    const roleProfile = role
        ? {
              role,
              profile: process.env.CLOCKIFY_MOCK_PROFILE?.trim() || "a",
              matrix: process.env.CLOCKIFY_MOCK_MATRIX?.trim() || fileURLToPath(new URL("../spec/evidence/role-access-matrix.json", import.meta.url)),
          }
        : undefined;
    const mock = createMockClockifyServer(roleProfile ? { roleProfile } : {});
    const baseUrl = await mock.listen(port);
    console.log(`Mock Clockify server listening on ${baseUrl}`);
    console.log(`Workspace: ${mock.workspaceId}`);
    if (mock.role) console.log(`Role mode: ${mock.role.role}, profile ${mock.role.profile}`);
}

const invokedDirectly = process.argv[1] != null && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    });
}
