// @ts-check
/**
 * ESLint config for the hand-written wrapper layer: every top-level *.ts,
 * internal/** and tests/**. src/** is generated and wiped on every
 * `npm run sync`, so findings there would be churn. examples/** and docs/**
 * are not part of the build. The shared rules live in ../eslint.base.mjs.
 */
import { lintConfig } from "../eslint.base.mjs";

export default lintConfig({
    parserOptions: { projectService: true },
    ignores: ["src/**", "docs/**", "examples/**", "typedoc.config.mjs"],
    rules: {
        // A single-use type parameter on a PUBLIC generic is a deliberate
        // caller-pinning affordance, not an accident: `constructEvent<MyPayload>()`
        // and `suggestOptions<MyRow>()` exist so a consumer can name the type.
        // The rule cannot tell that apart from a redundant parameter, and 1.0
        // freezes these signatures.
        "@typescript-eslint/no-unnecessary-type-parameters": "off",
    },
    blocks: [
        {
            // Every `if (Error.captureStackTrace)` in errors.ts is host-engine
            // feature detection. `@types/node` declares `captureStackTrace` as a
            // required member, so the rule reads the guard as always-truthy, but
            // the method is a V8 extension and is absent on other engines. The
            // guard is therefore necessary and the type is what over-promises.
            //
            // The guard shape is also load-bearing for mutation proof: errors.ts
            // measures 93.28 against a floor of 93, and the guard-to-false mutants
            // are documented V8-equivalent. Mutation score is measured only by the
            // GitHub Mutation workflow, so a local rewrite of these seven lines
            // could not be re-measured before release.
            files: ["errors.ts", "webhooks.ts"],
            rules: {
                "@typescript-eslint/no-unnecessary-condition": "off",
            },
        },
    ],
});
