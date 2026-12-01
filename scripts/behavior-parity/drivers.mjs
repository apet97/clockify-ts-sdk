import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";

import { createMockClockifyServer } from "../mock-clockify-server.mjs";

export async function withMock(fn) {
    const mock = createMockClockifyServer();
    const baseUrl = await mock.listen();
    try {
        return await fn({ mock, baseUrl, workspaceId: mock.workspaceId, userId: mock.userId });
    } finally {
        await mock.close();
    }
}

async function withClockifyEnv({ baseUrl, workspaceId }, fn) {
    const keys = ["CLOCKIFY_API_KEY", "CLOCKIFY_WORKSPACE_ID", "CLOCKIFY_BASE_URL"];
    const prior = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    process.env.CLOCKIFY_API_KEY = "mock";
    process.env.CLOCKIFY_WORKSPACE_ID = workspaceId;
    process.env.CLOCKIFY_BASE_URL = baseUrl;
    try {
        return await fn();
    } finally {
        for (const key of keys) {
            if (prior[key] === undefined) delete process.env[key];
            else process.env[key] = prior[key];
        }
    }
}

export async function driveSdk({ baseUrl, workspaceId }, op) {
    const { createClockifyClient } = await import("../../wrapper/create-client.ts");
    const { errorCodeForStatus } = await import("../../wrapper/error-codes.ts");
    const client = createClockifyClient({ apiKey: "mock", environment: baseUrl, maxRetries: 0 });
    try {
        const data = await op(client, workspaceId);
        return { outcomeClass: "ok", errorCode: null, data };
    } catch (err) {
        const statusCode = err?.statusCode;
        return { outcomeClass: "error", errorCode: errorCodeForStatus(statusCode) ?? "error", raw: err };
    }
}

export async function driveCli({ baseUrl, workspaceId }, argv) {
    const { main } = await import("../../cli/src/index.ts");
    const logged = [];
    const errored = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (msg) => logged.push(String(msg ?? ""));
    console.error = (msg) => errored.push(String(msg ?? ""));
    let code;
    try {
        code = await withClockifyEnv({ baseUrl, workspaceId }, () =>
            main(["node", "clk115", "--json", ...argv]),
        );
    } finally {
        console.log = originalLog;
        console.error = originalError;
    }
    const stdout = logged[logged.length - 1] ?? "";
    const stderr = errored[errored.length - 1] ?? "";
    if (code !== 0) {
        let errorCode = null;
        try {
            errorCode = JSON.parse(stderr).code ?? null;
        } catch {
        }
        return { outcomeClass: "error", errorCode, raw: { code, stdout, stderr } };
    }
    return { outcomeClass: "ok", errorCode: null, data: JSON.parse(stdout) };
}

async function withMcpClient({ baseUrl, workspaceId }, fn) {
    const { loadContext } = await import("../../mcp/src/client.ts");
    const { buildServer } = await import("../../mcp/src/server.ts");
    const ctx = loadContext({
        CLOCKIFY_API_KEY: "mock",
        CLOCKIFY_WORKSPACE_ID: workspaceId,
        CLOCKIFY_BASE_URL: baseUrl,
    });
    const server = buildServer(ctx, { statelessToolGroups: "all" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new McpClient({ name: "behavior-parity", version: "0.0.0" });
    await client.connect(clientTransport);
    try {
        return await fn(client);
    } finally {
        await client.close();
        await server.close();
    }
}

function normalizeMcpResponse(response) {
    const text = (response.content ?? [])[0]?.text ?? "{}";
    const envelope = JSON.parse(text);
    if (response.isError || envelope.ok !== true) {
        return { outcomeClass: "error", errorCode: envelope.error?.code ?? null, raw: envelope };
    }
    return { outcomeClass: "ok", errorCode: null, data: envelope };
}

export async function driveMcp(mockCtx, toolName, args) {
    return withMcpClient(mockCtx, async (client) => {
        const response = await client.callTool({ name: toolName, arguments: args });
        return normalizeMcpResponse(response);
    });
}

export async function driveMcpGuarded(mockCtx, toolName, args) {
    return withMcpClient(mockCtx, async (client) => {
        const preview = await client.callTool({ name: toolName, arguments: { ...args, dry_run: true } });
        const previewResult = normalizeMcpResponse(preview);
        if (previewResult.outcomeClass !== "ok") {
            throw new Error(`dry_run for ${toolName} did not succeed: ${JSON.stringify(previewResult)}`);
        }
        const confirmToken = previewResult.data.data.confirm_token;
        const response = await client.callTool({
            name: toolName,
            arguments: { ...args, confirm_token: confirmToken },
        });
        return normalizeMcpResponse(response);
    });
}
