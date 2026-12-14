// @ts-check
// The entry points are the source of every subpath in package.json "exports", plus the generated resources.
import { readFileSync } from "node:fs";

const { exports: entryPoints } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

/** @type {Partial<import("typedoc").TypeDocOptions>} */
export default {
    entryPoints: [
        ...Object.values(entryPoints).map(({ import: built }) => built.default.replace(/^\.\/dist\/esm\/(.*)\.js$/, "$1.ts")),
        "src/api/resources",
    ],
    entryPointStrategy: "expand",
    out: "../docs/api",
    name: "@apet97/clockify115-sdk",
    includeVersion: true,
    readme: "./README.md",
    excludePrivate: true,
    excludeProtected: true,
    excludeInternal: true,
    excludeExternals: true,
    githubPages: true,
    skipErrorChecking: true,
    hideGenerator: false,
    navigationLinks: {
        "Behavior reference": "https://apet97.github.io/clockify-ts-sdk/behavior/",
        GitHub: "https://github.com/apet97/clockify-ts-sdk",
        npm: "https://www.npmjs.com/package/@apet97/clockify115-sdk",
    },
    sort: ["source-order"],
};
