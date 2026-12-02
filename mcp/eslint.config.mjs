// @ts-check
/**
 * ESLint config for the @apet97/clockify-mcp-115 hand-written surface
 * (src/** plus tests/**). Type-aware rules read each file in the first program
 * that holds it. tsconfig.lint.json holds the Node sources and their tests
 * without the DOM library, as the build compiles them. tsconfig.app.json holds
 * the browser files of the report app and the tests that load them. The shared
 * rules live in ../eslint.base.mjs.
 */
import { lintConfig, noRequestCasts } from "../eslint.base.mjs";

export default lintConfig({
    parserOptions: { project: ["./tsconfig.lint.json", "./tsconfig.app.json"] },
    rules: {
        // The server marshals loosely-typed Clockify API responses through
        // tool and resource handlers that are async by SDK interface, so a
        // handler that awaits nothing is normal here.
        "@typescript-eslint/require-await": "off",
    },
    blocks: [
        {
            // The tool modules read Clockify wire responses through the generated
            // SDK types. Those types over-promise: the schema marks fields required
            // that the live API omits or sends as null (docs/api-behavior.md). Every
            // remaining finding here is a defensive `?.` or `??` on exactly such a
            // field, so the rule is judging the guards against a type the repo
            // already knows is wrong. Deleting them would bring those bugs back.
            files: ["src/tools/**/*.ts"],
            rules: {
                "@typescript-eslint/no-unnecessary-condition": "off",
            },
        },
        noRequestCasts,
    ],
});
