// Local-only scratch database. Use a cached image, an ephemeral loopback port, RAM-backed data
// and a new password per run. Never accepts an external connection string.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const image = "postgres:18.6@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722";

export async function withIsolatedPostgres(execute) {
    // Reuse the repository's MCP dev environment. Neither the SDK nor its declarations import pg.
    const { Pool } = createRequire(new URL("../../mcp/package.json", import.meta.url))("pg");
    const home = mkdtempSync(join(tmpdir(), "clockify-pg-"));
    const password = randomBytes(32).toString("hex");
    const database = "sync_" + randomBytes(8).toString("hex");
    const user = "sync_test";
    const docker = (...args) => execFileSync("docker", ["--host", "unix:///var/run/docker.sock", ...args], {
        cwd: home, env: { PATH: process.env.PATH, HOME: home, POSTGRES_PASSWORD: password },
        encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    let id;
    let pool;
    function cleanup() {
        try {
            if (id) docker("stop", "--timeout", "2", id);
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    }
    process.once("exit", cleanup);
    try {
        const container = docker("run", "--detach", "--rm", "--pull=never", "--name", "clockify-sync-" + randomUUID(),
            "--publish", "127.0.0.1::5432", "--tmpfs", "/var/lib/postgresql:rw,nosuid,size=256m",
            "--env", "POSTGRES_USER=" + user, "--env", "POSTGRES_DB=" + database, "--env", "POSTGRES_PASSWORD", image);
        assert.match(container, /^[a-f0-9]{64}$/);
        id = container;
        const mapped = docker("port", id, "5432/tcp");
        assert.match(mapped, /^127\.0\.0\.1:\d+$/);
        const port = Number(mapped.split(":")[1]);
        pool = new Pool({ host: "127.0.0.1", port, user, password, database, ssl: false,
            max: 6, connectionTimeoutMillis: 3000, statement_timeout: 5000 });
        const deadline = Date.now() + 30_000;
        for (;;) {
            try {
                await pool.query("SELECT 1");
                break;
            } catch (error) {
                if (Date.now() >= deadline) throw error;
                await delay(200);
            }
        }
        return await execute(pool);
    } finally {
        try {
            await pool?.end();
        } finally {
            process.off("exit", cleanup);
            cleanup();
        }
    }
}
