# Releasing packages

Published `@azohra/xc.*` packages version and release independently. Contributors record change intents with `pnpm change` as described in [CONTRIBUTING.md](CONTRIBUTING.md); this document covers maintainer release preparation, publication, and recovery.

## Versioning rules

While packages are below v1, use `minor` for features and breaking changes (including migration notes in the summary) and `patch` for compatible fixes. The `versioning.maxBump: minor` setting rejects major bumps until deliberately lifted for a stable v1 release.

## Preparing a release

Merges to `main` trigger the **Prepare release** workflow, which runs `mise run release:prepare` to open or update a single release PR from the `release/main` branch. pnpm updates package versions, internal workspace dependency ranges, changelogs, and `.changeset/ledger.yaml` together. There is no separate release-plan file.

- Review versions, dependency updates, changelogs, and `.changeset/ledger.yaml` together on the PR.
- Leave the release PR open while changes accumulate; merge it when ready to publish.
- Put package code and change intents in preceding PRs, not directly in the release PR.
- No release PR is opened when all pending intents specify `--bump none`.
- Run **Prepare release** manually at any time to refresh the PR.

To prepare the same files locally, branch from current `main` and run:

```sh
mise run release:prepare
mise run check
```

Commit the updated manifests, changelogs, and `.changeset/ledger.yaml` together and open a PR.

## Publishing to npm

Merging the `release/main` PR triggers the **Release** workflow automatically on that exact merge commit. Ordinary development PRs never publish. For a locally prepared release PR on another branch, trigger **Release** manually with the merged commit's full SHA in the `commit` input.

Packages publish only from GitHub Actions; `mise run release` refuses to run locally. The workflow:

1. Reads the new `.changeset/ledger.yaml` entries and version changes from the target commit.
2. Builds the packages and publishes them to npm with provenance statements. npm trusted publishing authorizes the workflow by its file (`release.yml`), so no npm token is stored.
3. Waits for npm to serve the published versions, then pushes matching package tags and creates a GitHub Release per package with its generated changelog section.

GitHub Releases are not marked as the repository latest because packages version independently. Publication never pushes back to `main`.

## npm malware-scan wait and recovery

npm scans each accepted version before serving it and responds as if the version does not exist until the scan finishes. npm's [2026-07-28 announcement](https://github.blog/changelog/2026-07-28-npm-publish-time-malware-scanning-and-dual-use-metadata/) cites about five minutes typically and fifteen or more under load. **Release** waits up to twenty minutes for published versions to appear before tagging and exits without tagging if npm takes longer.

If publication stops partway through, wait until npm serves the accepted versions and re-run **Release** manually with the same merged commit SHA in `commit`:

- pnpm skips versions already published on npm.
- The release task creates any missing package tags and GitHub Releases.
- Existing matching releases are skipped, conflicting release notes stop the run without overwriting, and existing tags are never moved.
- Retries remain safe after `main` has moved ahead.

## CI boundaries

The required PR Check runs the complete check suite against an up-to-date base. Site deployment runs from `main` independently of package releases. Neither site deployment nor package publication re-runs the test suite.
