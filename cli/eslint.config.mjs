// @ts-check
/**
 * ESLint config for the @apet97/clockify-cli-115 hand-written surface
 * (src/** plus tests/**). The shared rules live in ../eslint.base.mjs.
 */
import { lintConfig, noRequestCasts } from "../eslint.base.mjs";

export default lintConfig({
    parserOptions: { project: ["./tsconfig.lint.json"] },
    rules: {
        // The CLI marshals loosely-typed Clockify API responses for display;
        // the unsafe-* family floods on that legitimate `unknown` handling,
        // and command handlers are async by interface. The higher-value
        // rules (no-base-to-string, restrict-template-expressions, import
        // order, consistent-type-imports) stay on.
        "@typescript-eslint/no-unsafe-member-access": "off",
        "@typescript-eslint/no-unsafe-assignment": "off",
        "@typescript-eslint/no-unsafe-call": "off",
        "@typescript-eslint/no-unsafe-argument": "off",
        "@typescript-eslint/no-unsafe-return": "off",
        "@typescript-eslint/require-await": "off",
    },
    blocks: [noRequestCasts],
});
