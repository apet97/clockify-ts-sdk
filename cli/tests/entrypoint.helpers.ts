import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import { afterEach } from "vitest";

export const CLI_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
export const temporaryDirectories: string[] = [];
export const servers: Server[] = [];

export function runNode(
    args: string[],
    env: NodeJS.ProcessEnv,
    command = process.execPath,
): Promise<{ code: number | null; stderr: string; stdout: string }> {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: path.resolve(import.meta.dirname, "../.."),
            env,
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
            stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
            stderr += chunk;
        });
        child.once("error", reject);
        child.once("close", (code) => resolve({ code, stderr, stdout }));
    });
}

afterEach(async () => {
    await Promise.all(
        servers.splice(0).map(
            (server) =>
                new Promise<void>((resolve, reject) => {
                    server.close((error) => (error ? reject(error) : resolve()));
                }),
        ),
    );
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

export const listen = async (answer: RequestListener): Promise<number> => {
    const server = createServer(answer);
    servers.push(server);
    return await new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            resolve((server.address() as AddressInfo).port);
        });
    });
};
export const tags = (name: string): RequestListener => (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ id: "t", name }));
};
export const account = (port: number) => ({
    ...process.env,
    CLOCKIFY_API_KEY: "test-key",
    CLOCKIFY_WORKSPACE_ID: "w",
    CLOCKIFY_BASE_URL: `http://127.0.0.1:${port}/api/v1`,
});
export const row = '{"operation":"tags.create","body":{"name":"focus"}}\n';
