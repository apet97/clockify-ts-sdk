# Changelog

All notable changes to `@apet97/clockify115-cli` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- A task name resolves through the project when Clockify refuses the task list to the role (Access projects
  information off).

### Fixed

- The `next` commands of a receipt carry the `--profile`, `--workspace` and host options of the run that printed them,
  so they address the same workspace when they run later in a shell with other defaults. `clk115 stop`, `clk115 log`
  and `clk115 tags create|update` point at the entry or tag they wrote.

- `clk115 projects delete` and `clk115 clients delete` keep the HTTP status and the `archived` stage in the error of a
  delete that failed after the archive, now that the SDK wraps that error.
- `clk115 auth login` puts the previous key back when reading the new key back from the keychain fails, not only when
  it reads back a different value, and says whether the previous key is back or the store may still hold the new one.
  It reads the previous key back before saying so, and it does not repeat the store's own messages.

## [0.1.0] — 2026-12-02

First release.
