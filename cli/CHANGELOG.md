# Changelog

All notable changes to `@apet97/clockify115-cli` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- A task name resolves through the project when Clockify refuses the task list to the role (Access projects
  information off).

### Fixed

- `clk115 auth login` puts the previous key back when reading the new key back from the keychain fails, not only when
  it reads back a different value, and says whether the previous key is back or the store may still hold the new one.

## [0.1.0] — 2026-12-02

First release.
