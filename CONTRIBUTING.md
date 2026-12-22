# Contributing to xc

Focused fixes and additions that strengthen xc's published contracts, flight
analysis, airspace auditing, replay engine, or documentation are welcome. For a
substantial change, open an issue first to settle the approach before writing
code.

## Set up the workspace

Install [mise](https://mise.jdx.dev/) and clone the repository. mise supplies
the pinned toolchain. The first task run from the repository root installs
workspace dependencies and re-runs whenever the lockfile changes.

## Verify a change

Run the narrowest useful task while you work:

```sh
mise run lint       # formatting, linting, and workflow validation
mise run typecheck  # typecheck every package and the site
mise run test       # package test suites
mise run check      # the complete repository check suite
```

`mise tasks ls` lists all root tasks. `mise run check` must pass before
committing; GitHub Actions runs the same checks on pull requests and manual
dispatches.

Keep tests deterministic: use committed IGC and OpenAir fixtures, fixed clocks,
and synthetic flight profiles. Keep network probes separate from the test suite.

## Code and documentation standards

- Validate external inputs (IGC logs, OpenAir text, GeoJSON features) at
  package boundaries; internal layers should rely on parsed contracts.
- Keep pure flight analysis and airspace geometry independent of browser
  rendering or map engines.
- Update implementation, tests, and affected documentation in the same change.
- Give each fact one authoritative home and link to it elsewhere. Verify
  commands, links, package names, and current behaviour before committing.
- Use straight quotes in repository prose, sentence case for headings, and the
  language conventions in [BRAND.md](BRAND.md).

## Package changes and releases

Published packages version independently. Whenever a change touches a public
package, record the affected packages, bump level, and consumer-facing summary
with `pnpm change` alongside the code (use `--bump none` with a short reason
when a change needs no release). PR Check requires a change intent for every
modified public package; Dependabot updates that edit only the lockfile need
none, while manifest edits do.

While packages are pre-1.0, use `minor` for features and breaking changes (with
migration notes in the summary) and `patch` for compatible fixes. Maintainer
release preparation, npm publication, malware-scan timeouts, and recovery steps
are documented in [RELEASING.md](RELEASING.md).

## Submit the change

Keep commits focused and use Conventional Commit subjects. A pull request
should explain the user-visible change, note the checks that passed, and
include a change intent whenever a published package changed.
