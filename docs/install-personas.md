# Install Personas

This repo has three user-facing packages. Pick the path that matches what you are trying to do.

## SDK user

Use this when you are writing TypeScript or JavaScript code and want direct Clockify API access.

```bash
npm install clockify-sdk-ts-115
```

Minimal code:

```typescript
import { createClockifyClient } from "clockify-sdk-ts-115";

const client = createClockifyClient({ apiKey: process.env.CLOCKIFY_API_KEY! });
const tags = await client.tags.list({ workspaceId: process.env.CLOCKIFY_WORKSPACE_ID! });
console.log(tags);
```

Before trusting a tarball, run:

```bash
make pack-smoke
```

## CLI user

Use this when you want terminal commands or scriptable JSON.

```bash
npm install --global @apet97/clockify-cli-115
export CLOCKIFY_API_KEY=...
export CLOCKIFY_WORKSPACE_ID=...
clk115 status
clk115 --json tags list --limit 5
```

Optional shell completions (add `~/.zfunc` to zsh’s `fpath` before `compinit`, or source the Bash file in your shell):

```bash
mkdir -p ~/.zfunc ~/.config/fish/completions
clk115 completion zsh > ~/.zfunc/_clk115
clk115 completion bash > ~/.clk115-completion.bash
clk115 completion fish > ~/.config/fish/completions/clk115.fish
```

`CLOCKIFY_BASE_URL` and `--base-url` are only for mock/replay gateways or private test environments. Do not set them for normal Clockify use.

## MCP user

Use this when an MCP client should call Clockify tools.

```bash
npm install --global @apet97/clockify-mcp-115
```

MCP client config:

```json
{
  "mcpServers": {
    "clockify": {
      "command": "clockify115-mcp",
      "env": {
        "CLOCKIFY_API_KEY": "your_key_here",
        "CLOCKIFY_WORKSPACE_ID": "your_workspace_id_here"
      }
    }
  }
}
```

Start with `clockify_status`, then prefer workflow tools such as `clockify_create_work_package`, `clockify_log_work`, and `clockify_review_day` before low-level domain tools.

That configuration is the single-user local stdio path. With the API-key HTTP service, a remote caller supplies their own Clockify API key and
workspace on each request. The advanced deployment supports OAuth principals and
encrypted Clockify credentials in PostgreSQL. Both reject local Clockify credential
variables. See the [remote operations guide](./mcp-remote-operations.md).

## Distribution personas (how you ship and update)

The CLI and MCP packages use the unofficial `@apet97` npm scope and the SDK is unscoped; the
default *dev* loop is still local tarballs. The distribution personas below cover
how a consumer installs, smoke-tests, updates, debugs, and reasons about security
for each path. They install the same packages (`clockify-sdk-ts-115`,
`@apet97/clockify-cli-115`, `@apet97/clockify-mcp-115`).

### 1. Local tarball user (default)

You consume a `npm pack` artifact directly — no registry involved.

- **Install:** In a bootstrapped checkout, run `cd wrapper && npm run build && npm pack`.
  From the consuming project, run `npm install /path/to/the-generated.tgz` with the actual tarball path. Build and
  pack `cli` or `mcp` from its own workspace when consuming that package.
  Commit the resolved tarball integrity to your lockfile.
- **Smoke test:** `make pack-smoke` (builds, packs, installs into a throwaway
  consumer, and imports the public surface) and `make pack-snapshot-check` (the
  file lists match `wrapper/.packsnapshot`, `cli/.packsnapshot` and `mcp/.packsnapshot`).
- **Update path:** re-pack on each version bump and re-pin the new tarball; diff
  `wrapper/.packsnapshot` to see exactly which files changed in the artifact.
- **Support / debug:** `node scripts/repo-doctor.mjs`, `clk115 doctor`, and the
  `clockify://mcp/doctor` MCP resource.
- **Security:** SDK and CLI tarballs ship their compiled `dist`, package
  metadata, README, and license. MCP also ships its checksum-verified
  `migrations` directory for remote mode. Verify the exact list with
  `npm pack --dry-run`. Never embed `CLOCKIFY_API_KEY` in code — local stdio
  reads it from env. API-key HTTP reads it from a request header. Optional OAuth administration accepts it through stdin.

### 2. Internal registry user

You republish to a private registry (Verdaccio, Artifactory, GitHub Packages).

- **Install:** point the scope/registry at your internal host, then
  `npm install clockify-sdk-ts-115` as usual.
- **Smoke test:** `make pack-smoke` before publish; in the consumer repo, an
  import smoke that resolves the public surface.
- **Update path:** republish on version bump; let Renovate/Dependabot pin ranges.
  Use the changelog for each package you distribute.
- **Support / debug:** the same doctors; if your registry records provenance,
  verify signatures on install.
- **Security:** keep registry auth tokens server-side; run `make package-contract`,
  `make dependency-boundary`, and `node scripts/check-npm-audit.mjs` before publishing internally.

### 3. Public npm user

Public npm publication is tag-gated and requires explicit maintainer approval;
`publishConfig` and the `prepublishOnly` gates stay intact.

- **Install:** `npm install clockify-sdk-ts-115`.
- **Smoke test:** the same `make pack-smoke`; consumers can verify provenance.
- **Update path:** track semver; watch `wrapper/CHANGELOG.md` and
  [`migration-guide.md`](./migration-guide.md) for breaking changes.
- **Support / debug:** follow [`support-runbook.md`](./support-runbook.md) and
  attach the output of `node scripts/create-support-bundle.mjs`.
- **Security:** releases carry sigstore provenance via the gated release
  workflow; the `-115` suffix is intentional trademark distance from Clockify.
