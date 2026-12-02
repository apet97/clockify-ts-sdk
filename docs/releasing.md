# Releasing

CI publishes a package to npm when a maintainer pushes its version tag. Nothing is published
from a laptop. Every tag needs the explicit approval of a maintainer. `prepublishOnly` and
`publishConfig.provenance` are safety equipment, not that approval.

[`ci-contract.json`](./ci-contract.json) and the workflows in `.github/workflows/` say what
each release workflow proves before it writes anything.

**npm Trusted Publishing.** The three release workflows grant `id-token: write` and install a
pinned npm 11.20.0 right before publish (Node 22.13.0 bundles npm 10.x; OIDC publishing needs
npm >= 11.5.1). With `secrets.NPM_TOKEN` unset, `NODE_AUTH_TOKEN` is empty and npm exchanges
the job's OIDC id-token for a short-lived publish token; a set `NPM_TOKEN` remains an optional
fallback. `scripts/release-publish.mjs` fails closed before any registry write when neither
credential is usable.

## Prepare

1. **Changelog.** Every change since the last tag has an entry. Rename `[Unreleased]` to
   `[X.Y.Z] — YYYY-MM-DD` and put a new empty `[Unreleased]` above it.
2. **Version.** A new public name is a minor. A removed name or a changed default is a major,
   and the [migration guide](./migration-guide.md) says what replaces it.
3. **Manifests.** Change `version` in the `package.json` of the package. MCP has a second copy
   in `mcp/manifest.json`. A new SDK major also moves the peer range of the CLI and MCP.
   `make version-consistency` names a file that was forgotten. Do not edit
   `generated/version.ts`, which is derived.
4. **Live evidence.** A bump of `wrapper/package.json` makes the live evidence stale. Run the
   [campaign](./maintenance-playbook.md#live-evidence-campaign-approval-and-import) after the
   last edit of a governed file, and get its approval.
5. **Pull request.** Open `chore(release): vX.Y.Z`, collect the evidence below, and wait for
   Workspace CI, CodeQL and Docs.

## Evidence

A release is not ready because the code looks finished. Each row needs the output of a real
run on the commit that gets the tag.

| Evidence | Command |
|---|---|
| Every offline check, the release-blocking proof, determinism, packed consumers, coverage, the npm audit and the budgets pass on a clean tree. | `make perfect-full` |
| The spec is the one at its public commit. | `make openapi-source-lock` |
| The budgets are calibrated, if the runtime changed materially. | `make performance-receipt` |
| The models match the code, if a covered file changed. | `make formal-verify` |
| The remote service works, if MCP runtime code changed. | `make mcp-remote-proof mcp-container-smoke mcp-container-service-proof` |
| A run in the sacrificial sandbox passed with zero leftovers. A failed run is rerun. | `make perfect-live` |

For a handoff, attach the output and the support bundle
(`node scripts/create-support-bundle.mjs --output /tmp/clockify-support-bundle.json`). Never
attach API keys, workspace ids, `.env` files, raw logs or probe captures.

## Tag

Tags have the prefix of the package. `make tag-hygiene` rejects a bare `vX.Y.Z`, which
triggers nothing. Never push a tag that differs from the version in `package.json`. The
workflow fails, and the tag stays.

```bash
git tag -a clockify115-sdk-vX.Y.Z -m "clockify115-sdk-vX.Y.Z"
git push origin clockify115-sdk-vX.Y.Z
```

**Tag the SDK first.** The CLI and MCP declare a peer range that the SDK on the registry must
satisfy. Push `clockify115-cli-vX.Y.Z` and `clockify115-mcp-vX.Y.Z` after the SDK is on npm and attested.

## After the tag

1. Check npm:

   ```bash
   npm view clockify-sdk-ts-115 version
   npm view clockify-sdk-ts-115 dist.integrity
   npm view clockify-sdk-ts-115 dist.signatures
   ```

2. **A red run usually still published.** The check for registry propagation can give up
   before npm serves the new version. Read `dist.integrity` before you react, and never tag
   again because of that signal.
3. A merge after the tag can put new work under the released heading. Check
   `git merge-base --is-ancestor <commit> <tag>` before you file a change under a released
   version.
4. Rotate `NPM_TOKEN` if the token fallback is configured.
5. A tag does not deploy the API docs. A push to `main` or a manual run of the Docs workflow
   does.

## Without npm

A tarball is the default way to hand over a package that should not be published. Run
`make perfect-full`, which installs the packed packages in new projects, and attach the
tarball with the output. A GitHub release without npm, or a change of a release workflow, needs the approval
of a maintainer and proof that the tag does not publish by accident.

release-please is retired. Never merge a release-please pull request.

## If Clockify adopts the project

Adoption requires the vendor to accept ownership. Transfer the repository,
choose the vendor npm scope and three package names, and switch npm trusted
publishing and provenance to the transferred repository and release workflows.
Agree on new binary names for `clk115`, `clockify115` and the `clockify115-mcp*`
commands. Register the vendor-owned MCP registry identity. Replace the
independence and trademark notice with vendor-approved wording and point
support and private security reports at the vendor's contacts.
