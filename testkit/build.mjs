import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { transformSync } from "esbuild";

const folder = fileURLToPath(new URL("dist/", import.meta.url));
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder);
const sibling = /((?:from|import)\s+["']\.\/[\w-]+)\.mjs(["'])/g;
for (const module of ["fixtures", "index", "mock-clockify-server", "scenarios", "cassettes"]) {
    const source = readFileSync(new URL(module + ".mjs", import.meta.url), "utf8");
    writeFileSync(folder + module + ".mjs", source);
    const { code } = transformSync(source.replace(sibling, "$1.cjs$2"), {
        target: "node22", format: "cjs", platform: "node", charset: "utf8",
    });
    writeFileSync(folder + module + ".cjs", code);
    if (module === "fixtures") continue;
    const types = readFileSync(new URL(module + ".d.mts", import.meta.url), "utf8");
    writeFileSync(folder + module + ".d.mts", types);
    writeFileSync(folder + module + ".d.cts", types.replace(sibling, "$1.cjs$2"));
}
