# Changelog

## [Unreleased]

## [0.3.0] — 2026-12-13

### Added

- Preserve supplied workspace and user ID types in the seeder. Reject swapped SDK ID brands at compile time while continuing to accept ordinary string fixtures. No SDK dependency.

### Fixed

- Keep client selection and archive status in project-list cassettes. Apply the empty-description filter in multi-currency report fixtures.

## [0.2.0] — 2026-12-13

### Added

- Record and replay report filters, weekly dates, rates and per-currency totals with fractional precision.
- Calculate separate USD and EUR earnings on summary and detailed reports in the multiple-currencies scenario.

### Fixed

- Preserve the observed own-row restriction for a member using historical role profile d.

## [0.1.0] — 2026-12-13

### Added

- A standalone Clockify loopback server, workspace seeder, role fixtures, named scenarios and redacted cassette recording and replay.
- Reproduce the observed refusal for an omitted required time entry text field.
