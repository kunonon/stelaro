# stelaro

A desktop app for managing Kubernetes clusters, built with Tauri 2 (Rust) and React.

## Requirements

- Run `pnpm` and `cargo` inside the development container, not on the host. Start the container with `make up`, and run commands with `docker compose exec dev <command>`.
- `make host` is for a person to check the UI on the host (such as macOS). Implementation and verification happen inside the container as before.
- After changing code, pass `make check` with the container running. It runs lint, type checking, tests, and the Rust format check, lint and tests together.
- Run automatic formatting and lint fixes with `docker compose exec dev pnpm lint:fix`.
- Add dependencies with `docker compose exec dev pnpm add <package>`. Editing the dependencies in `package.json` by hand puts it out of step with the lockfile, so `pnpm install --frozen-lockfile` at startup fails and the app does not start.
- If the app no longer starts because the lockfile does not match, update the lockfile with `docker compose run --rm --no-deps -T dev pnpm install` and then run `make up` again.
- For Rust dependencies, after changing `src-tauri/Cargo.toml`, update `Cargo.lock` with a normal build (such as `cargo build`), check the diff and then commit. `make check` passes `--locked`, so it fails if `Cargo.lock` does not match.
- `make up` also starts a development Kubernetes cluster (k3s). It appears in the app as `stelaro-dev`. Rust tests that connect to this cluster are not included in `make check`, so run them with `docker compose exec dev sh -c "cd src-tauri && cargo test -- --ignored"`.
- Write everything in the repository in English: UI text, comments, test names, documents, commit messages and PRs.
- When changing the shape of the settings file (`settings.json`), add a migration step to `src/adapter/out/migrations.ts`. What to do is described in docs/development.md, "Changing the shape of the settings file".
- When changing `src/`, follow `.claude/rules/frontend-architecture.md`. It describes the layer structure and how to add `ui/` components with shadcn/ui.
