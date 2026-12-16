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
    ],
});
