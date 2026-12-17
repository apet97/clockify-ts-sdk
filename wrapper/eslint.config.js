import { lintConfig } from "../eslint.base.mjs";

export default lintConfig({
    parserOptions: { projectService: true },
    ignores: ["src/**", "docs/**", "examples/**", "typedoc.config.mjs"],
    rules: {
        "@typescript-eslint/switch-exhaustiveness-check": "error",
    },
    blocks: [
        {
            name: "Explicit type arguments for suggestOptions, constructEvent and type equality",
            files: ["resolve.ts", "webhooks.ts", "tests/wire-shape.test.ts"],
            rules: {
                "@typescript-eslint/no-unnecessary-type-parameters": "off",
            },
        },
        {
            name: "The root entry still re-exports its deprecated money and invoice helpers",
            files: ["index.ts"],
            rules: {
                "@typescript-eslint/no-deprecated": "off",
            },
        },
        {
            name: "The deadline test runs the README's own code, as written, through new Function",
            files: ["tests/whole-operation-deadline.test.ts"],
            rules: {
                "@typescript-eslint/no-implied-eval": "off",
            },
        },
    ],
});
