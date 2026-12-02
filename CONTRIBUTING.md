# Contributing

The repository holds three npm packages: the SDK in `wrapper/`, the CLI in `cli/` and the
MCP server in `mcp/`. The SDK core is generated from the OpenAPI file in `spec/corrected/`.

## Build and test

You need Node 22.13 or later. Nothing here needs Docker or Clockify credentials.

```bash
git clone https://github.com/apet97/clockify-ts-sdk.git
cd clockify-ts-sdk
npm ci
make sdk-codegen       # generates the SDK core
npm run build
npm test
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make contract-gates   # the offline checks CI runs
```

`make help` lists every other target.

## Propose a change

1. Open an issue first for anything larger than a fix, so the approach can be agreed.
2. Do not edit `wrapper/src/**`: it is generated. Change the spec or the generator in
   `scripts/generate-sdk-from-openapi.mjs`, then run `make sdk-codegen`.
3. Add a test that fails without your change, and add a line to the `CHANGELOG.md` of each
   package you change.
4. Use [Conventional Commits](https://www.conventionalcommits.org/), one change per commit,
   and open a pull request. CI must pass.

Never commit `CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID` or any other secret. Tests that call
the live API create and delete records, so run them only in a workspace you can throw away.

For security issues follow [SECURITY.md](./SECURITY.md) instead of opening an issue.
