#!/usr/bin/env node
// The mock server answers the routes and sends the headers that the mock-backed tests rely on, and every surface
// has such a test.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createMockClockifyServer } from "./mock-clockify-server.mjs";

const WORKSPACE_ID = "000000000000000000000001";
const ROUTES = [
    "GET /user",
    "GET /workspaces",
    "GET /workspaces/{workspaceId}/tags",
    "POST /workspaces/{workspaceId}/tags",
    "DELETE /workspaces/{workspaceId}/tags/{tagId}",
    "GET /workspaces/{workspaceId}/clients",
    "GET /workspaces/{workspaceId}/projects",
    "GET /workspaces/{workspaceId}/time-entries/status/in-progress",
    "GET /workspaces/{workspaceId}/invoices",
    "POST /workspaces/{workspaceId}/invoices",
    "GET /workspaces/{workspaceId}/invoices/{invoiceId}",
    "PUT /workspaces/{workspaceId}/invoices/{invoiceId}",
];
const MOCK_TESTS = {
    "wrapper/tests/mock-clockify.test.ts": ["createClockifyClient", "iterAll", "Deep Work"],
    "wrapper/tests/wire-shape-http.test.ts": ["invoiceUpdateBodyFromExisting", "taxPercent", "lastInvoicePut"],
    "cli/tests/mock-clockify.test.ts": ["CLOCKIFY_BASE_URL", "--base-url", "tags"],
    "mcp/tests/mock-clockify.test.ts": ["loadContext", "CLOCKIFY_BASE_URL", "clockify_status"],
};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

const mock = createMockClockifyServer();
const baseUrl = await mock.listen();
try {
    if (mock.workspaceId !== WORKSPACE_ID) failures.push(`the default workspace is ${mock.workspaceId}`);
    const tagId = mock.state.tags[0].id;
    const invoiceId = mock.state.invoices[0].id;
    for (const route of ROUTES) {
        const [method, template] = route.split(" ");
        const url = template.replace("{workspaceId}", WORKSPACE_ID).replace("{tagId}", tagId).replace("{invoiceId}", invoiceId);
        const response = await fetch(`${baseUrl}${url}`, { method, headers: { "X-Api-Key": "mock" } });
        await response.text();
        if (response.status === 404) failures.push(`${route} is not served`);
        if (!response.headers.has("X-Request-Id")) failures.push(`${route} has no X-Request-Id`);
        if (route === "GET /workspaces" && !response.headers.has("Last-Page")) failures.push(`${route} has no Last-Page`);
    }
} finally {
    await mock.close();
}

for (const [file, markers] of Object.entries(MOCK_TESTS)) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    for (const marker of ["createMockClockifyServer", ...markers]) {
        if (!text.includes(marker)) failures.push(`${file} does not use ${marker}`);
    }
}

if (failures.length > 0) {
    console.error("mock Clockify contract failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}
console.log(`mock Clockify contract passed (${ROUTES.length} routes, ${Object.keys(MOCK_TESTS).length} test files)`);
