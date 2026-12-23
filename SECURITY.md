# Security Policy

## Supported versions

The packages are `@apet97/clockify115-sdk`, `@apet97/clockify115-cli` and
`@apet97/clockify115-mcp`. Security fixes go into the latest version of each.

## Reporting a Vulnerability

**Do NOT open a public GitHub issue for security vulnerabilities.**

Use one of the private disclosure channels below:

1. **GitHub Security Advisories (preferred)** — open a private
   advisory at
   [github.com/apet97/clockify-ts-sdk/security/advisories/new](https://github.com/apet97/clockify-ts-sdk/security/advisories/new).
   This gives us a private channel to discuss the issue + draft a
   CVE if needed.
2. **Direct email** — `petkovic.aleksandar037@gmail.com` with
   subject prefix `[security] @apet97/clockify115-sdk:`. PGP key
   fingerprint not yet published; ping if you need one.

### What to include

- The package and version affected.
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

Moderate and low issues are fixed in a regular release, and are always
acknowledged and tracked privately.

## Scope

In scope: the SDK, the CLI and the MCP server as published to npm, including
the generated SDK code, webhook signature verification and the MCP
confirmation flow.

### Webhook callback URL validation

`assertSafeWebhookUrl` from `@apet97/clockify115-sdk/webhooks` checks a webhook
callback URL offline. It rejects non-HTTPS URLs, embedded credentials,
localhost-style names, and every non-global IP literal. Literal IPs must be
ordinary global-unicast space; private, loopback, link-local, documentation,
benchmarking, translation, multicast, and other special-purpose ranges fail
closed.

The MCP server and `clk115 webhooks create` call it before they send a URL. The
SDK's `webhooks.create` and `webhooks.update` do not, and neither do
`clk115 operations call`, `clk115 batch` and `clk115 api`. If a user gives you
the URL, call the function before you send it.

Known limitation: DNS rebinding is outside that offline guard. Clockify owns the
outbound socket that later connects to the callback URL, so a hostname that
passes local literal-host checks could still resolve differently for Clockify.
For sensitive deployments, mitigate this operationally with resolve-then-pin or
egress-allowlist controls at the receiving edge.

Out of scope (report upstream):
- The Clockify API itself. Report to Clockify directly.
- Third-party dependencies. Report a vulnerability in a dependency to
  that library.

## Disclosure policy

We follow a coordinated-disclosure model. After a fix ships,
we'll publish:
- A GitHub Security Advisory referencing the CVE (if any).
- A `CHANGELOG.md` entry under the patched version.
- A credit line for the reporter (with permission).

We won't publish technical details before the fix has been
available on npm for at least 14 days, unless the vulnerability
is already public.
