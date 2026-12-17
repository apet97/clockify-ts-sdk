# Repository decisions

Each row gives a reason that the code alone does not show. Package rows are in `wrapper/`, `cli/`, `mcp/` and `testkit/` `DECISIONS.md`.

## Configuration

| Part | Decision and evidence |
| --- | --- |
| no `@ts-check` in `eslint.base.mjs`, `cli/eslint.config.mjs` and `wrapper/typedoc.config.mjs` | No tsconfig type-checks these files: the tsconfig files include only `src/**/*.ts` and `tests/**/*.ts`, and no package sets `allowJs` or `checkJs`. `npm run lint` and `make lint-config` load the ESLint configs, and TypeDoc validates its options when `npm run docs` runs. |
| `eslint.base.mjs` import-x settings | Sources import `"./x.js"`. Without `"import-x/extensions": [".ts"]` and the resolver alias from `.js` to `[".ts", ".js"]`, the import rules do not find `./x.ts` and check nothing. `make lint-config` (scripts/eslint-config.test.mjs) checks that `import-x/no-cycle` reports a cycle in cli, mcp and wrapper. |
| `eslint.base.mjs` `restrict-template-expressions` | `strictTypeChecked` sets `allowNumber: false`. A number in a message cannot throw or print `[object Object]`, so `allowNumber` is true, and the rule still guards unknown values and objects. |
| `eslint.base.mjs` `no-non-null-assertion` off | All three packages use `noUncheckedIndexedAccess`, which types each array index as possibly undefined. `!` states a bounds invariant that the compiler cannot see and emits no code. The rule would replace erased assertions with dead runtime branches, also in `webhook-url.ts`, whose SSRF checks Stryker scores against a pinned floor. |
| `eslint.base.mjs` `no-unnecessary-boolean-literal-compare` off | When the packages moved to `strictTypeChecked` on 2026-08-05 (commit 74c4f4a5), the autofix of this rule changed three `x !== true` guards in `wrapper/internal/routing.ts` to `!x`. That accepted truthy non-booleans such as `1` or `"yes"`, the plain-JS input that the validator must refuse. Where the rule fires here, the value crosses a JS-caller or wire boundary that does not enforce the boolean type. |
| `eslint.base.mjs` rules off in `tests/**/*.ts` | These `strictTypeChecked` rules pay off in production code and cost more than they give in a test. A wrong `!` in an assertion fails the test, and a void arrow shorthand in a mock is clear. A test checks states that the types call impossible and keeps deprecated surface working, so `no-deprecated`, `no-unnecessary-condition` and `no-invalid-void-type` are noise there. |
