import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { build, transformSync } from "esbuild";
import { loadEmulatorModel } from "./emulator-model.mjs";

const folder = fileURLToPath(new URL("dist/", import.meta.url));
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder);
const sibling = /((?:from|import)\s+["']\.\/[\w-]+)\.mjs(["'])/g;

async function bundle(module) {
    const directory = fileURLToPath(new URL("./", import.meta.url));
    const result = await build({
        absWorkingDir: directory, entryPoints: [module + ".mjs"], platform: "node", target: "node22",
        bundle: true, format: "esm", write: false, charset: "utf8",
        alias: { "@apet97/clockify115-sdk/webhook-events": "../wrapper/webhook-events.ts",
            "@apet97/clockify115-sdk/webhook-codecs": "../wrapper/webhook-codecs.ts",
            "@apet97/clockify115-sdk/dates": "../wrapper/dates.ts",
            "@apet97/clockify115-sdk/input-limits": "../wrapper/input-limits.ts" },
        external: module === "index" ? ["./emulator.mjs", "./mock-clockify-server.mjs", "./scenarios.mjs", "./cassettes.mjs"] :
            ["./scenarios.mjs", "./mock-clockify-server.mjs", "./entry-shapes.mjs", "./report-rows.mjs", "./fixtures.mjs"],
        plugins: [{
            name: "standalone-emulator",
            setup(builder) {
                builder.onLoad({ filter: /emulator-model\.mjs$/ }, () => ({
                    resolveDir: directory,
                    contents: `
                        import { canPerform } from "../wrapper/capabilities.ts";
                        import { CAPABILITY_SOURCES as files, CAPABILITY_PROFILES as workspaceProfiles } from "../wrapper/internal/capability-data.ts";
                        export function loadEmulatorModel() {
                            return { canPerform, files, workspaceProfiles, data: ${JSON.stringify(loadEmulatorModel().data)} };
                        }
                    `,
                }));
                // The twin loads the SDK's plan guard through tsx from source; a bundle carries it instead.
                builder.onLoad({ filter: /emulator-plans\.mjs$/ }, ({ path }) => {
                    const source = readFileSync(path, "utf8");
                    const loader = /let guard;\nfunction matrix\(\) \{[\s\S]*?\n\}\n/;
                    if (!loader.test(source)) throw new Error("emulator-plans.mjs no longer loads the plan guard as the build expects");
                    const catalog = 'catalog ??= createRequire(import.meta.url)("tsx/cjs/api").require("../wrapper/operations.ts", import.meta.url);';
                    if (!source.includes(catalog)) throw new Error("emulator-plans.mjs no longer loads the operation catalog as the build expects");
                    return { resolveDir: directory, loader: "js", contents: source.replace(loader,
                        'import * as planGuard from "../wrapper/plan-guard.ts";\nimport * as operationCatalog from "../wrapper/operations.ts";\n' +
                        'function matrix() { return planGuard; }\n').replace(catalog, "catalog ??= operationCatalog;") };
                });
                builder.onLoad({ filter: /addon-scopes\.json$/ }, ({ path }) => {
                    const { operations } = JSON.parse(readFileSync(path, "utf8"));
                    return { loader: "json", contents: JSON.stringify({
                        operations: operations.map(({ operation, service, addonScope: { status, scope } }) =>
                            ({ operation, service, addonScope: { status, scope } })),
                    }) };
                });
            },
        }],
    });
    return result.outputFiles[0].text;
}

const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
for (const module of ["fixtures", "entry-shapes", "report-rows", "index", "mock-clockify-server", "scenarios", "cassettes", "emulator"]) {
    // report-rows imports the generated paging table, and entry-shapes a function of emulator-values.mjs. cassettes
    // and entry-shapes import plain-equal.mjs. None of these is a published file: bundle them in.
    const source = ["emulator", "index", "report-rows", "entry-shapes", "cassettes"].includes(module) ? await bundle(module) : read(module + ".mjs");
    writeFileSync(folder + module + ".mjs", source);
    const { code } = transformSync(source.replace(sibling, "$1.cjs$2"), {
        target: "node22", format: "cjs", platform: "node", charset: "utf8",
    });
    writeFileSync(folder + module + ".cjs", code);
    if (["fixtures", "entry-shapes", "report-rows"].includes(module)) continue;
    const types = read(module + ".d.mts").replace('export * from "./addon.mjs";', () => read("addon.d.mts"));
    writeFileSync(folder + module + ".d.mts", types);
    writeFileSync(folder + module + ".d.cts", types.replace(sibling, "$1.cjs$2"));
}
