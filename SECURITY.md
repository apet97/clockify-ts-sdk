# Security Policy

## Supported Versions

The public packages in this repo are `clockify-sdk-ts-115`,
`@apet97/clockify-cli-115`, and `@apet97/clockify-mcp-115`. Security fixes
land on the latest minor of the latest major; older majors receive
security fixes only when there's no migration path and the fix is
trivial.

The table below applies when SDK 6.0.0 ships. Until then, the latest published major remains the supported line.

| Version | Supported |
|---|---|
| `6.x` (SDK `6.0.0` release line) | Supported on the latest minor |
| `1.x`–`5.x` | Security fixes only where there is no migration path and the fix is trivial |
| `0.x` (pre-1.0) | Unsupported |

### npm distribution tags

Successful npm releases use the default `latest` dist-tag.
The release process does not publish to a `next` dist-tag.

## Reporting a Vulnerability

**Do NOT open a public GitHub issue for security vulnerabilities.**

Use one of the private disclosure channels below:

1. **GitHub Security Advisories (preferred)** — open a private
   advisory at
   [github.com/apet97/clockify-ts-sdk/security/advisories/new](https://github.com/apet97/clockify-ts-sdk/security/advisories/new).
   This gives us a private channel to discuss the issue + draft a
   CVE if needed.
2. **Direct email** — `petkovic.aleksandar037@gmail.com` with
   subject prefix `[security] clockify-sdk-ts-115:`. PGP key
   fingerprint not yet published; ping if you need one.

### What to include

- The package and version affected, for example
  `clockify-sdk-ts-115@2.0.0`, `@apet97/clockify-cli-115@2.0.0`, or
  `@apet97/clockify-mcp-115@2.0.0`.
- A minimal reproducer (TypeScript or JavaScript). Don't include
  real API keys or workspace IDs.
- The expected vs actual behavior.
- Severity assessment from your perspective.

### Response timeline

| Stage | Target |
|---|---|
| First acknowledgment | within **72 hours** of receipt |
| Triage + severity confirmation | within **7 days** |
| Fix shipped or patched (for critical) | within **14 days** |
| Fix shipped or patched (for high) | within **30 days** |
| CVE published (if applicable) | with the fix release |

Slower-cadence issues (moderate / low) move on the regular
release schedule but always get an acknowledgment and private
tracking. npm publication remains an explicit tag-gated action rather than a
routine development step. If a supported fix is intentionally not published to
npm, it ships as a tagged commit, tarball, or maintainer-approved artifact.

## Scope

In scope:
- The hand-written SDK wrapper surface in `wrapper/`
  (`create-client.ts`, `composed-fetch.ts`, `iter.ts`,
  `webhooks.ts`, `pagination.ts`, `index.ts`).
- The CLI surface in `cli/`, including JSON output and exit codes.
- The MCP surface in `mcp/`, including tool envelopes, output
  schemas, resources, prompts, and confirmation flow.
- The publish pipeline (`.github/workflows/release.yml`) if a
  maintainer explicitly chooses to publish.
- The dual ESM + CJS build chain (`tsconfig.{esm,cjs}.json`,
  `scripts/finalize-cjs.sh`, `scripts/verify-dual-build.sh`).
- Webhook signature verification (`webhooks.ts`).

### Webhook callback URL validation

The SDK, CLI, and MCP server share an offline webhook callback URL guard that
rejects non-HTTPS URLs, embedded credentials, localhost-style names, and every
non-global IP literal before registering a Clockify webhook. Literal IPs must be
ordinary global-unicast space; private, loopback, link-local, documentation,
benchmarking, translation, multicast, and other special-purpose ranges fail
closed.

Known limitation: DNS rebinding is outside that offline guard. Clockify owns the
outbound socket that later connects to the callback URL, so a hostname that
passes local literal-host checks could still resolve differently for Clockify.
For sensitive deployments, mitigate this operationally with resolve-then-pin or
egress-allowlist controls at the receiving edge, and treat
`webhook-url-guard-no-dns-rebinding` in the threat model as an accepted
limitation unless a future network-aware guard is added.

Out of scope (report upstream):
- The synced Fern-generated SDK under `wrapper/src/**`. Any
  finding here belongs in the
  [Fern](https://github.com/fern-api/fern) tracker or in the
  spec-generator at
  [apet97/go-clockify](https://github.com/apet97/go-clockify).
- The Clockify API itself. Report to Clockify directly.
- Third-party dependencies. Dependabot tracks devDep updates;
  for runtime CVEs in a transitive, file a bug against the
  upstream library.

## Disclosure policy

We follow a coordinated-disclosure model. After a fix ships,
we'll publish:
- A GitHub Security Advisory referencing the CVE (if any).
- A `CHANGELOG.md` entry under the patched version.
- A credit line for the reporter (with permission).

We won't publish technical details before the fix has been
available on npm for at least 14 days, unless the vulnerability
is already public.

## Past incidents

- **Sandbox API key in repository history (2026-08).** An API key for the
  project's dedicated sandbox workspace was committed in local working files
  and in a test fixture. The key was revoked and rotated, and on 2026-08-30 the
  repository history was rewritten to remove the affected files and redact the
  fixture. The key only ever granted access to a throwaway sandbox workspace
  that holds no customer data. If you cloned the repository before that date,
  re-clone it: the commit hashes changed.
