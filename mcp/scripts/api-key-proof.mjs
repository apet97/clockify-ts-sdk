import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { createMockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
import { confirmationToken, discoveredExecutor, requestHttp, toolEnvelope } from "./container-service-proof-http.mjs";

async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return server.address().port;
}

export async function proveApiKeyService() {
    // Exercise the public Fetch handler directly as well as the compiled Node entrypoint.
    const { createClockifyMcpHttpHandler } = await import("../dist/http.js");
    const portable = createClockifyMcpHttpHandler({ mode: "api-key", hostAllowlist: ["localhost"], logger() {} });
    try {
        portable.setReady(true);
        const missing = await portable.fetch(new Request("http://localhost/mcp", {
            method: "POST", headers: { host: "localhost" },
        }));
        assert.equal(missing.status, 401);
        assert.equal(missing.headers.get("www-authenticate"), 'Bearer realm="clockify-mcp"');
        portable.setReady(false);
        const ready = await portable.fetch(new Request("http://localhost/readyz", { headers: { host: "localhost" } }));
        assert.equal(ready.status, 503);
    } finally {
        await portable.close();
    }
    const callers = Array.from({ length: 2 }, () => {
        const workspace = randomBytes(12).toString("hex");
        return {
            key: randomBytes(32).toString("hex"),
            workspace,
            mock: createMockClockifyServer({ workspaceId: workspace }),
        };
    });
    let verifications = 0;
    let count = 0;
    let hold = false;
    let release;
    let held = 0;
    let denied;
    const barrier = new Promise((resolve) => {
        release = resolve;
    });
    const upstream = createServer(async (req, res) => {
        count++;
        const caller = callers.find(({ key }) => key === req.headers["x-api-key"]);
        if (!caller) {
            res.writeHead(401).end();
            return;
        }
        if (req.method === "GET" && req.url === "/api/v1/user") {
            verifications++;
            res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: caller.workspace }));
            return;
        }
        if (!req.url.includes("/workspaces/" + caller.workspace + "/")) {
            const status = req.url.includes("/tags") ? 404 : 403;
            res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ message: "Denied " + caller.key }));
            return;
        }
        if (denied) {
            res.writeHead(denied, { "content-type": "application/json" });
            res.end(JSON.stringify({ message: "Rejected " + caller.key }));
            return;
        }
        if (hold) {
            held++;
            await barrier;
        }
        caller.mock.server.emit("request", req, res);
    });
    const mockPort = await listen(upstream);
    const reservation = createServer();
    const port = await listen(reservation);
    await new Promise((resolve) => reservation.close(resolve));
    const host = "127.0.0.1:" + port;
    const child = spawn(
        process.execPath,
        [
            "--import",
            new URL("./api-key-proof-preload.mjs", import.meta.url).href,
            fileURLToPath(new URL("../dist/http-main.js", import.meta.url)),
        ],
        {
            stdio: ["ignore", "pipe", "pipe"],
            env: {
                PATH: process.env.PATH,
                PROOF_UPSTREAM: "http://127.0.0.1:" + mockPort,
                CLOCKIFY_MCP_PORT: String(port),
                CLOCKIFY_MCP_MAX_CONCURRENT_PER_CALLER: "1",
            },
        },
    );
    let logs = "";
    for (const stream of [child.stdout, child.stderr])
        stream.on("data", (data) => {
            logs += data;
        });
    const exited = once(child, "exit");
    const checkSecrets = (value) => {
        for (const caller of callers)
            assert.ok(!value.includes(caller.key), "credential exposed in logs or response");
    };
    const waitFor = async (predicate, description) => {
        for (let i = 0; i < 500; i++) {
            if (predicate()) return;
            assert.ok(
                child.exitCode === null && child.signalCode === null,
                "service exited before " + description,
            );
            await delay(20);
        }
        throw new Error("timed out waiting for " + description);
    };
    let sequence = 0;
    async function rpc(method, caller, name, args, workspace = caller?.workspace) {
        const id = ++sequence;
        const legacy = method === "initialize";
        const version = "2026-07-28";
        const response = await requestHttp(
            port,
            "/mcp" + (workspace ? "?workspace_id=" + workspace : ""),
            {
                method: "POST",
                headers: {
                    host,
                    accept: "application/json, text/event-stream",
                    "content-type": "application/json",
                    ...(caller === undefined
                        ? {}
                        : caller === callers[0]
                          ? { authorization: "Bearer " + caller.key }
                          : { "x-api-key": caller.key }),
                    ...(legacy ? {} : { "mcp-protocol-version": version, "mcp-method": method }),
                    ...(name ? { "mcp-name": name } : {}),
                },
                body: JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    method,
                    params: legacy
                        ? {
                              protocolVersion: "2025-06-18",
                              capabilities: {},
                              clientInfo: { name: "proof", version: "1" },
                          }
                        : {
                              _meta: {
                                  "io.modelcontextprotocol/protocolVersion": version,
                                  "io.modelcontextprotocol/clientCapabilities": {},
                              },
                              ...(name ? { name, arguments: args } : {}),
                          },
                }),
            },
        );
        checkSecrets(JSON.stringify(response));
        return { id, response };
    }
    async function direct(caller, name, args, workspace) {
        const { response, id } = await rpc("tools/call", caller, name, args, workspace);
        return toolEnvelope(response, id);
    }
    async function call(caller, tool, args, workspace) {
        const search = await direct(caller, "clockify_tools_search", { query: tool, limit: 1 }, workspace);
        const executor = discoveredExecutor(search, tool,
            tool === "clockify_tags_delete" ? "clockify_tools_write" : "clockify_tools_read");
        return direct(caller, executor, { tool, arguments: args }, workspace);
    }
    try {
        await waitFor(
            () => logs.includes('"phase":"ready"'),
            "API-key readiness with OAuth imports blocked",
        );
        for (const path of ["/healthz", "/readyz"]) {
            const res = await requestHttp(port, path, { method: "GET", headers: { host } });
            assert.equal(res.status, 200);
            checkSecrets(JSON.stringify(res));
        }
        assert.equal((await rpc("tools/list")).response.status, 401);
        assert.equal(count, 0, "health and anonymous admission reached Clockify");
        for (const method of ["initialize", "server/discover", "tools/list"]) {
            const { response } = await rpc(method, callers[0]);
            assert.equal(response.status, 200);
            assert.match(response.headers["content-type"], /^application\/json/u);
            assert.ok(
                response.body.includes(
                    method === "initialize"
                        ? "protocolVersion"
                        : method === "tools/list"
                          ? "clockify_tools_search"
                          : "supportedVersions",
                ),
            );
        }
        assert.equal(verifications, 1, "discovery did not share one key verification");
        assert.equal(count, verifications, "discovery performed a domain operation");
        const catalog = JSON.parse((await rpc("tools/list", callers[0])).response.body).result;
        assert.equal(catalog.cacheScope, "private");
        assert.ok(!catalog.tools.some(t => t.name === "clockify_tags_list"));
        assert.ok((await direct(callers[0], "clockify_plan_change", { goal: "review time" })).ok);

        const otherWorkspace = callers[1].workspace;
        const status = await direct(callers[0], "clockify_status", {}, otherWorkspace);
        assert.equal(status.error.code, "auth_or_permission");
        const tags = await call(callers[0], "clockify_tags_list", {}, otherWorkspace);
        assert.equal(tags.error.code, "not_found");

        const list = async (caller) => await call(caller, "clockify_tags_list", {});
        for (const status of [401, 403]) {
            denied = status;
            assert.equal((await list(callers[0])).error.code, "auth_or_permission");
        }
        denied = undefined;
        const beforeMistypedArgument = count;
        const misplaced = await call(callers[0], "clockify_tags_get", { tagId: callers[0].key });
        assert.equal(misplaced.ok, false);
        assert.equal(count, beforeMistypedArgument, "credential in a tool URL reached the upstream");
        const sensitivePreview = await call(callers[0], "clockify_tags_delete", {
            tagId: callers[0].key, dry_run: true,
        });
        assert.equal(sensitivePreview.ok, false, "confirmation store retained a credential in a preview");
        const tagId = callers[0].mock.state.tags[0].id;
        const remove = (caller, controls, workspace) =>
            call(caller, "clockify_tags_delete", { tagId, ...controls }, workspace);
        const preview = await remove(callers[0], { dry_run: true });
        const controls = { confirm_token: confirmationToken(preview) };
        const refused = [false, {
            code: "invalid_request",
            message: "confirmation token was not issued, expired, or was already used",
            confirmation: "unavailable",
        }, {
            retryable: false,
            hint: "Read back the affected records before starting a fresh preview. A previous write may have applied.",
        }];
        for (const [caller, workspace] of [
            [callers[1], callers[0].workspace],
            [callers[0], callers[1].workspace],
        ]) {
            const foreign = await remove(caller, controls, workspace);
            assert.deepEqual([foreign.ok, foreign.error, foreign.recovery], refused);
        }
        assert.ok((await remove(callers[0], controls)).ok);
        // A replayed token and another caller's token must look the same.
        const replayed = await remove(callers[0], controls);
        assert.deepEqual([replayed.ok, replayed.error, replayed.recovery], refused);
        hold = true;
        const concurrent = Promise.all(callers.map(list));
        void concurrent.catch(() => {}); // Observed below after releasing the upstream barrier.
        await waitFor(() => held === 2, "two concurrently admitted upstream calls");
        const busy = (await rpc("tools/list", callers[0], undefined, undefined, callers[1].workspace)).response;
        assert.equal(busy.status, 429);
        assert.equal(busy.headers["retry-after"], "1");
        child.kill("SIGTERM");
        await waitFor(() => logs.includes('"phase":"draining"'), "SIGTERM drain");
        release();
        const [first, second] = await concurrent;
        assert.ok(first.ok && second.ok);
        assert.deepEqual([first.data.length, second.data.length], [1, 2]);
        await waitFor(() => logs.includes('"phase":"stopped"'), "completed drain");
        await waitFor(() => child.exitCode !== null || child.signalCode !== null, "service exit");
        const [code] = await exited;
        assert.equal(code, 0);
        checkSecrets(logs);
    } finally {
        release();
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await exited;
        upstream.closeAllConnections();
        await new Promise((resolve) => upstream.close(resolve));
    }
    console.log(
        "API-key proof passed: isolated module graph, discovery, two callers, one-use confirmation, concurrency, secret checks and SIGTERM drain",
    );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await proveApiKeyService();
