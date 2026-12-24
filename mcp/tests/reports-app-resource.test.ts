import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it } from "vitest";

import {
    REPORTS_APP_MIME_TYPE,
    REPORTS_APP_RESOURCE_URI,
} from "../src/apps/report-app/constants.js";
import { buildReportsAppHtml } from "../src/apps/report-app/html.js";
import { registerReportsAppResource } from "../src/apps/report-app/resource.js";
import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";

let closeCurrent: () => Promise<void> = async () => {};
const execFileAsync = promisify(execFile);
const mcpDirectory = fileURLToPath(new URL("..", import.meta.url));

afterEach(async () => {
    await closeCurrent();
    closeCurrent = async () => {};
});

describe("Reports MCP App resource", () => {
    it("lists and reads one auditable resource with identical locked-down UI metadata", async () => {
        const server = new McpServer(
            { name: "reports-app-resource-test", version: "1.0.0" },
            { capabilities: { resources: {} } },
        );
        registerReportsAppResource(server, async () => "<!doctype html><title>Ledger</title>");
        const client = await connect(server);

        const listed = (await client.listResources()).resources.find(
            (resource) => resource.uri === REPORTS_APP_RESOURCE_URI,
        );
        expect(listed).toMatchObject({
            uri: REPORTS_APP_RESOURCE_URI,
            mimeType: REPORTS_APP_MIME_TYPE,
            _meta: {
                ui: {
                    prefersBorder: true,
                    csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
                },
            },
        });
        expect(listed?._meta).not.toHaveProperty("ui/resourceUri");
        expect(listed?._meta?.ui).not.toHaveProperty("permissions");
        expect(listed?._meta?.ui).not.toHaveProperty("domain");

        const read = await client.readResource({ uri: REPORTS_APP_RESOURCE_URI });
        expect(read.contents).toHaveLength(1);
        expect(read.contents[0]).toMatchObject({
            uri: REPORTS_APP_RESOURCE_URI,
            mimeType: REPORTS_APP_MIME_TYPE,
            text: "<!doctype html><title>Ledger</title>",
            _meta: listed?._meta,
        });
    });

    it("makes exactly five report tools app-visible and every other tool model-only", async () => {
        const context: Context = {
            workspaceId: "workspace-for-listing",
            client: {} as Context["client"],
        };
        const client = await connect(buildServer(context, { statelessToolGroups: "all" }));
        const tools = (await client.listTools()).tools;
        const appVisible = tools.filter((tool) => {
            const ui = record(tool._meta?.ui);
            return Array.isArray(ui?.visibility) && ui.visibility.includes("app");
        });

        expect(appVisible.map((tool) => tool.name).sort()).toEqual([
            "clockify_reports_attendance",
            "clockify_reports_detailed",
            "clockify_reports_expense",
            "clockify_reports_summary",
            "clockify_reports_weekly",
        ]);
        for (const tool of appVisible) {
            expect(tool._meta).toMatchObject({
                ui: {
                    resourceUri: REPORTS_APP_RESOURCE_URI,
                    visibility: ["model", "app"],
                },
            });
            expect(tool._meta).not.toHaveProperty("ui/resourceUri");
        }
        for (const tool of tools.filter((candidate) => !appVisible.includes(candidate))) {
            expect(tool._meta).toMatchObject({ ui: { visibility: ["model"] } });
        }
    });

    it("builds one self-contained HTML document and rejects incomplete templates", () => {
        const template = [
            "<!doctype html><style>/*__REPORTS_APP_STYLES__*/</style>",
            "<main id=app></main><script>/*__REPORTS_APP_SCRIPT__*/</script>",
        ].join("");
        const html = buildReportsAppHtml({
            template,
            styles: "body{color:CanvasText}",
            script: "document.querySelector('#app').textContent='ready';",
        });

        expect(html).toContain("body{color:CanvasText}");
        expect(html).toContain("textContent='ready'");
        expect(html).not.toContain("__REPORTS_APP_");
        expect(html).not.toMatch(/<(?:link|iframe)\b|<script[^>]+src=/iu);
        expect(() =>
            buildReportsAppHtml({
                template: "<style>/*__REPORTS_APP_STYLES__*/</style>",
                styles: "",
                script: "",
            }),
        ).toThrow(/exactly one.*SCRIPT/u);
    });

    it("keeps App-only modules in typecheck and esbuild but out of the server emit graph", async () => {
        const tsc = resolve(mcpDirectory, "node_modules", "typescript", "bin", "tsc");
        const listFiles = async (project: string): Promise<string> =>
            (await execFileAsync(process.execPath, [tsc, "-p", project, "--listFilesOnly"], { cwd: mcpDirectory }))
                .stdout;
        const { scripts } = JSON.parse(await readFile(resolve(mcpDirectory, "package.json"), "utf8")) as {
            scripts: Record<string, string>;
        };
        const typecheckProjects = [...(scripts["type-check"] ?? "").matchAll(/tsc -p (\S+)/g)].flatMap((match) =>
            match[1] === undefined ? [] : [match[1]],
        );
        expect(typecheckProjects.length).toBeGreaterThan(0);
        const [buildFiles, typecheckFiles] = await Promise.all([
            listFiles("tsconfig.build.json"),
            Promise.all(typecheckProjects.map(listFiles)).then((lists) => lists.join("\n")),
        ]);
        const appModules = [
            "app-policy.ts",
            "html.ts",
            "model-validation.ts",
            "renderer.ts",
            "widget.ts",
        ];

        for (const module of appModules) {
            expect(typecheckFiles).toContain(`/src/apps/report-app/${module}`);
            expect(buildFiles).not.toContain(`/src/apps/report-app/${module}`);
        }
    });

    it("builds the Reports App without deleting existing server modules", async () => {
        const fixtureDirectory = await mkdtemp(join(tmpdir(), "clockify-reports-app-build-"));
        try {
            await mkdir(join(fixtureDirectory, "src", "apps"), { recursive: true });
            await mkdir(join(fixtureDirectory, "scripts"), { recursive: true });
            await cp(
                join(mcpDirectory, "src", "apps", "report-app"),
                join(fixtureDirectory, "src", "apps", "report-app"),
                { recursive: true },
            );
            await cp(
                join(mcpDirectory, "scripts", "build-reports-app.mjs"),
                join(fixtureDirectory, "scripts", "build-reports-app.mjs"),
            );
            const runtimeModule = join(
                fixtureDirectory,
                "dist",
                "apps",
                "report-app",
                "resource.js",
            );
            await mkdir(join(fixtureDirectory, "dist", "apps", "report-app"), {
                recursive: true,
            });
            await writeFile(runtimeModule, "runtime sentinel\n", "utf8");
            await symlink(
                resolve(mcpDirectory, "..", "node_modules"),
                join(fixtureDirectory, "node_modules"),
                "dir",
            );

            await execFileAsync(
                process.execPath,
                [join(fixtureDirectory, "scripts", "build-reports-app.mjs")],
                { cwd: fixtureDirectory },
            );

            const html = await readFile(
                join(fixtureDirectory, "dist", "apps", "reports-dashboard.html"),
                "utf8",
            );
            expect(html).toContain("Clockify Reports Ledger");
            expect(html).not.toContain("__REPORTS_APP_");
            expect(await readFile(runtimeModule, "utf8")).toBe("runtime sentinel\n");

            const notices = await readFile(
                join(fixtureDirectory, "dist", "apps", "THIRD_PARTY_NOTICES.txt"),
                "utf8",
            );
            for (const name of ["@modelcontextprotocol/ext-apps", "zod", "content-type"]) {
                expect(notices).toContain(name);
                const license = join(fixtureDirectory, "node_modules", name, "LICENSE");
                expect(notices).toContain((await readFile(license, "utf8")).trim());
            }
            expect(notices).toContain("@cfworker/json-schema");
            expect(notices).toContain("Copyright (c) 2020 Jeremy Danyow");
        } finally {
            await rm(fixtureDirectory, { recursive: true, force: true });
        }
    });
});

async function connect(server: McpServer): Promise<Client> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "reports-app-test-client", version: "1.0.0" });
    await client.connect(clientTransport);
    closeCurrent = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value))
        : undefined;
}
