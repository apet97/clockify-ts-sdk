import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { build, transformSync } from "esbuild";
import { loadEmulatorModel } from "./emulator-model.mjs";

const folder = fileURLToPath(new URL("dist/", import.meta.url));
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder);
const sibling = /((?:from|import)\s+["']\.\/[\w-]+)\.mjs(["'])/g;

// Use the SDK's matcher verbatim. Bundle redacted HTTP outcomes, default
// visibility and timing controls, route templates and source digests.
async function emulator() {
    const directory = fileURLToPath(new URL("./", import.meta.url));
    const { data } = loadEmulatorModel();
    const result = await build({
        absWorkingDir: directory, entryPoints: ["emulator.mjs"], platform: "node", target: "node22",
        bundle: true, format: "esm", write: false, charset: "utf8",
        external: ["./scenarios.mjs", "./entry-shapes.mjs", "./fixtures.mjs"],
        plugins: [{
            name: "standalone-emulator",
            setup(builder) {
                builder.onLoad({ filter: /emulator-model\.mjs$/ }, () => ({
                    resolveDir: directory,
                    contents: `
                        import { canPerform } from "../wrapper/capabilities.ts";
                        import { CAPABILITY_SOURCES as files, CAPABILITY_PROFILES as workspaceProfiles } from "../wrapper/internal/capability-data.ts";
                        export function loadEmulatorModel() {
                            return { canPerform, files, workspaceProfiles, data: ${JSON.stringify(data)} };
                        }
                    `,
                }));
            },
        }],
    });
    return result.outputFiles[0].text;
}

for (const module of ["fixtures", "entry-shapes", "index", "mock-clockify-server", "scenarios", "cassettes", "emulator"]) {
    const source = module === "emulator" ? await emulator() : readFileSync(new URL(module + ".mjs", import.meta.url), "utf8");
    writeFileSync(folder + module + ".mjs", source);
    const { code } = transformSync(source.replace(sibling, "$1.cjs$2"), {
        target: "node22", format: "cjs", platform: "node", charset: "utf8",
    });
    writeFileSync(folder + module + ".cjs", code);
    if (module === "fixtures" || module === "entry-shapes") continue;
    const types = readFileSync(new URL(module + ".d.mts", import.meta.url), "utf8");
    writeFileSync(folder + module + ".d.mts", types);
    writeFileSync(folder + module + ".d.cts", types.replace(sibling, "$1.cjs$2"));
}
