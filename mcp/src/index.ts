#!/usr/bin/env node

import { serveStdio, type StdioServerHandle } from "@modelcontextprotocol/server/stdio";

import { loadContext, warnStartupDiagnostics } from "./client.js";
import { resolvesToModule } from "./direct-invocation.js";
import { buildServer } from "./server.js";
import { selectReadOnly, selectToolSurface, selectUnattended } from "./tools/discovery.js";

export function main(): StdioServerHandle {
    const surface = selectToolSurface(process.env);
    const readOnly = selectReadOnly(process.env);
    const unattended = selectUnattended(process.env);
    const ctx = loadContext();
    warnStartupDiagnostics(ctx);
    return serveStdio(() => buildServer(ctx, { statelessToolGroups: surface, readOnly, unattended }), {
        legacy: "serve",
        onerror: reportFatalError,
    });
}

function reportFatalError(err: Error): void {
    process.stderr.write(`fatal: ${err.message}\n`);
    process.exitCode = 1;
}

export function isDirectInvocation(argv1: string | undefined): boolean {
    return resolvesToModule(argv1, import.meta.filename);
}

if (isDirectInvocation(process.argv[1])) {
    try {
        main();
    } catch (err: unknown) {
        reportFatalError(err instanceof Error ? err : new Error(String(err)));
    }
}
