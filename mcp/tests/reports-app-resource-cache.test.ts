import type * as FsPromises from "node:fs/promises";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";

const readFile = vi.hoisted(() => vi.fn());
vi.mock("node:fs/promises", async (importOriginal) => ({
    ...(await importOriginal<typeof FsPromises>()),
    readFile,
}));

import { REPORTS_APP_RESOURCE_URI } from "../src/apps/report-app/constants.js";
import { registerReportsAppResource } from "../src/apps/report-app/resource.js";

describe("Reports App bundle loading (security-deep-audit)", () => {
    it("retries the bundle read after a failed load instead of caching the rejection forever", async () => {
        readFile.mockRejectedValueOnce(Object.assign(new Error("too many open files"), { code: "EMFILE" }));
        readFile.mockResolvedValue("<!doctype html><title>Recovered</title>");
        const server = new McpServer(
            { name: "reports-app-cache-test", version: "1.0.0" },
            { capabilities: { resources: {} } },
        );
        registerReportsAppResource(server);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        const client = new Client({ name: "cache-test", version: "1.0.0" });
        await client.connect(clientTransport);
        try {
            await expect(client.readResource({ uri: REPORTS_APP_RESOURCE_URI })).rejects.toThrow();
            const read = await client.readResource({ uri: REPORTS_APP_RESOURCE_URI });
            expect(read.contents[0]).toMatchObject({ text: "<!doctype html><title>Recovered</title>" });
        } finally {
            await client.close();
            await server.close();
        }
    });
});
