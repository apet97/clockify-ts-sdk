import { lintConfig, noRequestCasts } from "../eslint.base.mjs";

export default lintConfig({
    parserOptions: { project: ["./tsconfig.lint.json", "./tsconfig.app.json"] },
    rules: {
        "@typescript-eslint/require-await": "off",
        "@typescript-eslint/no-deprecated": [
            "error",
            { allow: [{ from: "package", package: "@modelcontextprotocol/server", name: "getClientCapabilities" }] },
        ],
    },
    blocks: [
        {
            files: ["src/tools/**/*.ts"],
            rules: {
                "@typescript-eslint/no-unnecessary-condition": "off",
            },
        },
        noRequestCasts,
    ],
});
