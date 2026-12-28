# Releasing

How changes get from a pull request to a published macOS build.

## Branches

`develop` is the default branch, and feature pull requests target it. `main` holds what has been released: it changes only by merging the release pull request (`develop` into `main`).

## CI

[`ci.yml`](../.github/workflows/ci.yml) runs on every pull request and on pushes to `main`:

- the frontend lint, tests, type check and build, on Linux
- the Rust formatting check, Clippy and tests, on Linux and on macOS

`All CI jobs` passes only when all of them have. Tests that need the development cluster are not run in CI; run them with `docker compose exec dev sh -c "cd src-tauri && cargo test -- --ignored"`.

Pull requests to `main` also run [`release-check.yml`](../.github/workflows/release-check.yml). It checks that the version has not been released yet, and builds the same dmg that the release would publish. The dmg is attached to the run as an artifact, so it can be tried before merging.

Workflow actions are pinned to full commit SHAs and recorded in `.github/workflows/actions.lock`. After adding, removing or changing a `uses:` line, or a workflow, run `gh actions-lock --no-narrow` ([gh-actions-lock](https://github.com/github/gh-actions-lock)) and commit the lockfile. Do not edit it by hand.

## Making a release

Every push to `develop` creates or updates the release pull request, with notes generated from the merged pull requests.

1. If the title of the release pull request says that a version bump is required, bump `version` in `src-tauri/Cargo.toml`, run a build so that `Cargo.lock` follows, and merge that into `develop`. See [Bumping the release version](development.md#bumping-the-release-version).
2. Approve the workflow runs on the release pull request if GitHub holds them (it does for pull requests opened by a bot), and wait for them to pass.
3. Download the dmg from the `Release checks` run and try it on a Mac.
4. Merge the release pull request with **Create a merge commit**. Squashing would make the histories of `develop` and `main` diverge.

The merge starts [`release.yml`](../.github/workflows/release.yml), which builds the universal dmg, tags the commit `v<version>`, and publishes a GitHub Release with the dmg attached. If the run is interrupted before it publishes, start it again from the Actions tab on `main`.

A bad release is fixed by releasing the next version, not by moving the tag: users already have files written by that version.

## Release notes

Notes are grouped by label ([`release.yml`](../.github/release.yml)), and `label-pr.yml` applies the label from the title prefix:

| Title prefix                                      | Label           | Category      |
| ------------------------------------------------- | --------------- | ------------- |
| `feat:`                                           | `enhancement`   | Features      |
| `fix:`                                            | `bug`           | Bug Fixes     |
| `docs:`                                           | `documentation` | Documentation |
| `ci:`, `build:`                                   | `ci`            | Maintenance   |
| `chore:`, `refactor:`, `test:`, `perf:`, `style:` | `maintenance`   | Maintenance   |

Pull requests from forks get a read-only token, so their label has to be added by hand.

## Code signing

The app is signed ad hoc (`bundle.macOS.signingIdentity` is `-` in `src-tauri/tauri.conf.json`), because Apple silicon does not run unsigned code. It is not signed with a Developer ID and not notarized, which has two effects:

- macOS blocks the first launch until the user allows it under **Privacy & Security**.
- An ad hoc signature is different for every build, so macOS does not recognize an update as the same app. It may ask again for access to the keychain item that the app keeps. For the same reason, the Local Network permission may be asked for again or may not carry over.

With an Apple Developer Program membership, both go away: pass the certificate and the notarization credentials to the build step as described in [Tauri's guide](https://v2.tauri.app/distribute/sign/macos/). The `APPLE_SIGNING_IDENTITY` environment variable takes precedence over the value in `tauri.conf.json`.

## Third-party licenses

`tauri build` runs `scripts/third-party-licenses.mjs` before bundling. It collects the license texts of everything compiled into the app and puts them into `stelaro.app/Contents/Resources`. `build-macos.yml` checks that they are there.

- Code copied or adapted from another project is listed in `THIRD_PARTY_NOTICES.txt`. Apart from what came from shadcn/ui (the components in `src/adapter/in/ui` and the theme in `src/index.css`), a comment at the place where it is used says so too. Add an entry when you copy more.
- If a linked crate has no license file, the build stops and names it. Look up its copyright line and license, and add them to Part 2 of `THIRD_PARTY_NOTICES.txt`.

## Repository settings

The workflows rely on settings that are not in the repository:

- **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests** must be on, or the release pull request cannot be created.
- The labels `ci` and `maintenance` must exist, or `label-pr.yml` fails for those prefixes.
- Branch rulesets should require `All CI jobs` on `develop` and `main`, and also `Version bump check (release PRs)` on `main`, where only merge commits are allowed. A tag ruleset should block moving or deleting `v*` tags. The checks are matched by job name, so renaming those jobs requires updating the rulesets.
- **Settings → Advanced Security → Private vulnerability reporting** should be on, because the README sends security reports there.
