// Measure the built transport, including protocol-era projections. All token
// counts are o200k_base proxies, not billing estimates for a particular host.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { encode } from "gpt-tokenizer/encoding/o200k_base";

export const modern = "2026-07-28";
export const legacy = "2025-11-25";
const clientInfo = { name: "context-benchmark", version: "1" };
export const defaultDist = new URL("../dist/", import.meta.url);
export async function httpRuntime(dist) {
    const { createClockifyMcpHttpHandler } = await import(new URL("http.js", dist));
    const { loadContext } = await import(new URL("client.js", dist));
    return { createClockifyMcpHttpHandler, loadContext };
}
export function measure(value) {
    const json = JSON.stringify(value);
    return {
        bytes: Buffer.byteLength(json),
        proxyTokens: encode(json, { allowedSpecial: "all" }).length,
    };
}

export function stdio(env, dist = defaultDist) {
    const entry = fileURLToPath(new URL("index.js", dist));
    const child = spawn(process.execPath, [entry], {
        env: { PATH: process.env.PATH, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "", ...env },
        stdio: ["pipe", "pipe", "inherit"],
    });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    return {
        async send(message) {
            child.stdin.write(JSON.stringify(message) + "\n");
            if (message.id === undefined) return;
            for (;;) {
                const line = await lines.next();
                if (line.done) throw new Error("stdio server exited");
                const response = JSON.parse(line.value);
                if (response.id === message.id) return response;
            }
        },
        async close() {
            const closed = once(child, "close");
            child.stdin.end();
            await closed;
        },
    };
}

export function http(categories, { createClockifyMcpHttpHandler, loadContext }) {
    const url = new URL("https://mcp.example/mcp");
    const issuer = "https://issuer.example/";
    const service = createClockifyMcpHttpHandler({
        publicUrl: url,
        hostAllowlist: [url.host],
        trustedIssuer: issuer,
        oauthMetadata: {
            issuer,
            authorization_endpoint: issuer + "authorize",
            token_endpoint: issuer + "token",
            response_types_supported: ["code"],
        },
        verifier: {
            async verifyAccessToken() {
                return {
                    token: "",
                    clientId: clientInfo.name,
                    expiresAt: Math.floor(Date.now() / 1000) + 300,
                    scopes: ["clockify:read"],
                    resource: url,
                    extra: { clockifyPrincipal: { issuer, subject: clientInfo.name } },
                };
            },
        },
        resolveContext: async () => loadContext({}),
        logger: () => {},
    });
    service.setReady(true);
    const authorization = "Bearer " + crypto.randomUUID();
    return {
        async send(message, era) {
            const headers = {
                host: url.host,
                authorization,
                accept: "application/json, text/event-stream",
                "content-type": "application/json",
                "mcp-protocol-version": era,
                ...(era === modern ? { "mcp-method": message.method } : {}),
                ...(message.params?.name && era === modern ? { "mcp-name": message.params.name } : {}),
                ...(categories ? { "x-clockify-tool-categories": categories } : {}),
            };
            const response = await service.fetch(
                new Request(url, { method: "POST", headers, body: JSON.stringify(message) }),
            );
            if (!response.ok) throw new Error(await response.text());
            if (message.id === undefined) return;
            const body = await response.text();
            const data = response.headers.get("content-type")?.startsWith("text/event-stream")
                ? body
                      .split("\n")
                      .find((line) => line.startsWith("data: "))
                      ?.slice(6)
                : body;
            return JSON.parse(data);
        },
        close: () => service.close(),
    };
}

export function rpc(transport, era) {
    let id = 0;
    return async (method, params = {}) => {
        const message = {
            jsonrpc: "2.0",
            id: ++id,
            method,
            params:
                era === modern
                    ? {
                          ...params,
                          _meta: {
                              "io.modelcontextprotocol/protocolVersion": era,
                              "io.modelcontextprotocol/clientCapabilities": {},
                          },
                      }
                    : params,
        };
        const response = await transport.send(message, era);
        if (response.error) throw new Error(JSON.stringify(response.error));
        return { message, response, result: response.result };
    };
}
export async function initialize(call, transport, era) {
    if (era === modern) return call("server/discover");
    const reply = await call("initialize", { protocolVersion: era, capabilities: {}, clientInfo });
    await transport.send({ jsonrpc: "2.0", method: "notifications/initialized" }, era);
    return reply;
}
