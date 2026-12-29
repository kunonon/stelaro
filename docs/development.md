# Development

This document describes supported platforms, how to build and run stelaro, how releases work and how the code is structured.

## Supported platforms

- macOS: 13.3 or later. The UI is drawn with the OS's WebKit, so a WebKit equivalent to Safari 16.4 is required. `bundle.macOS.minimumSystemVersion` in `src-tauri/tauri.conf.json` sets 13.3 as the minimum, so the OS refuses to launch the app on older macOS. On macOS 11 and 12, installing Safari 16.4 also gives the same WebKit version, but they are not supported because there is no way to check this before launch.
- Windows: The UI is drawn with WebView2 and relies on WebView2's automatic updates. No minimum WebView2 version is set.
- Linux: The distribution targets and the minimum WebKitGTK version are not decided yet.

## Developing in the container

Development happens inside a container. The host needs only Docker (to check the UI on the host, it also needs Node, pnpm and Rust, as described in [Running on the host](#running-on-the-host)).

macOS and Linux are supported as development hosts. On Linux, `make up` passes the host uid and gid (`HOST_UID`, `HOST_GID`) and runs the dev container with them. Files that pnpm and cargo in the container write to the working tree belong to the host user. At every start, `dev-init`, which runs first, changes the owner of files owned by root in the volumes and in the working tree to that uid and gid. Running `docker compose up` directly does not pass the uid and gid, so it runs as root; on Linux, start with `make up`. On macOS they are not passed and it runs as root as before (Docker Desktop translates ownership). Linux inside WSL2 on Windows is expected to work with the same mechanism, but this has not been verified.

```sh
make up
```

The app's UI opens at a password-protected URL that is created at every `make up`. `make url` prints the URL (it is also in the `make logs` output and in `novnc-url.local` in the working tree). Opening <http://localhost:6080/>, without the password, prompts for it.
The first Rust build takes about 10 minutes. Check progress with `make logs`.

Closing the app window also stops the container. Run `make up` again to resume.

What runs in the container is the Linux version (WebKitGTK), so the look and behavior of the macOS and Windows versions cannot be checked there.
To check the UI on those OSes, start the app from the host with the steps in [Running on the host](#running-on-the-host).

`make up` also starts a development Kubernetes cluster (k3s). It appears as `stelaro-dev` in the app's cluster picker.
k3s runs kubelet and containerd inside the container, so it runs privileged. The API server port is not published to the host.
The dev container waits up to 60 seconds for k3s to write the kubeconfig. At every start k3s deletes the previous kubeconfig and writes it again. The dev container starts waiting after k3s has finished deleting it (the healthcheck has passed), so it never copies a kubeconfig with an old certificate, even after only the k3s data volume has been deleted by hand.
The k3s node name is fixed to `k3s`, and the node password is kept in a volume (`k3s_node`). Recreating the container does not register the node as a different one, and the Pods on it remain. If the IP changes on recreation, kube-proxy inside k3s exits once, taking k3s with it, so k3s is restarted up to 3 times when it exits with a failure. If the first start of k3s is so slow that the wait times out, the app starts without the development cluster and writes a line saying so to the `make logs` output (`k3s did not write /k3s/kubeconfig.yaml within 60 seconds`). If `stelaro-dev` does not appear in the cluster picker, look for this line, and if it is there, run `make down` and then `make up` again.

| Command                 | Description                                                                 |
| ----------------------- | --------------------------------------------------------------------------- |
| `make up` / `make down` | Start and stop the development containers                                   |
| `make logs`             | Vite and Rust build logs                                                    |
| `make url`              | The password-protected URL of the UI                                        |
| `make shell`            | A shell in the container                                                    |
| `make install`          | Reinstall after changing dependencies                                       |
| `make build`            | Release build (`src-tauri/target/release/stelaro` in the container)         |
| `make check`            | Lint, type check, tests, and Rust format check, lint and tests              |
| `make host`             | Start the app on the host (see [Running on the host](#running-on-the-host)) |

Run automatic formatting and lint fixes with `docker compose exec dev pnpm lint:fix`.
Rust build artifacts accumulate under new names every time dependencies or versions change. Old ones are deleted automatically at the start of `make up`, `make host` and `make build` and at the end of `make check` (`scripts/prune-target.mjs`). It keeps the newest 3 of each kind (5 for incremental build records) and does not delete those of dependency crates. To delete them right away, run `docker compose exec dev node scripts/prune-target.mjs`.

CI runs the same checks on every pull request (see [Releasing](releasing.md#ci)). Run `make check` in the container before opening a PR.

Rust tests that actually connect to the development cluster are not included in `make check`. Run them with this command.

```sh
docker compose exec dev sh -c "cd src-tauri && cargo test -- --ignored"
```

### Running on the host

To check the UI on the host OS, such as macOS, start the app on the host.
It runs a debug build as it is, without installing it.

```sh
make host
```

The host needs Node, pnpm, Rust and the build environment for that OS (Xcode Command Line Tools on macOS).

- Node: The Dockerfile uses 26. `engines` in `package.json` allows 22.x from 22.12, 24.x, and 26 or later.
- pnpm: Use 12.21.0, the same as `packageManager` in `package.json`. The Dockerfile installs it with `npm install -g pnpm@12.21.0`.
- Rust: 1.100.1. It is pinned in `rust-toolchain.toml`, and on a host that uses rustup, cargo sets up this version automatically. If you use [mise](https://mise.jdx.dev/), `mise use -g rust@1.100.1` also installs it. When upgrading, keep the rust tag in the Dockerfile, `rust-toolchain.toml` and the version in this section in step. `rust-version` (1.95) in `src-tauri/Cargo.toml` is the minimum required by the dependency kube, and is separate from the pinned version.

The first Rust build takes a few minutes.

It reads the same source as `make up`, so both can run at the same time.
Changes under `src/` show up in both UIs immediately. Changes under `src-tauri/` make both rebuild and restart.
The container keeps `node_modules` and `src-tauri/target` in volumes, so they do not mix with those on the host.

The app on the host differs from the app in the container in the following 3 points.

- Connections: It reads the host's kubeconfig (the `KUBECONFIG` environment variable, or `~/.kube/config` if unset). The development cluster (`stelaro-dev`) is not published to the host, so it does not appear in the cluster picker. You can change real clusters, so if you are only looking, do not make tabs Writable (new tabs open Read-only; see [Read-only mode](settings.md#read-only-mode)).
- Settings file: It is placed in the host OS's location, separate from the one in the container (`~/Library/Application Support/io.github.kunonon.stelaro/settings.json` on macOS).
- Window size: In the container, openbox maximizes the window. On the host, the window starts at the position and size it had when last closed (including whether it was maximized). The first launch starts at 1280×800. It cannot be made smaller than 960×600. If it was at a position where the title bar cannot be grabbed, for example on a monitor that has since been disconnected, it is shown at the center of the primary monitor. If it is larger than the work area, it is shrunk to fit.

After adding or removing a dependency, restart `make host` on the host and run `make install` in the container, because they have separate `node_modules`.

Implementation and automated verification (`make check`) happen inside the container as before.

### Panic log

An app built in release mode exits on the spot when anything in Rust panics (`panic = "abort"` in `src-tauri/Cargo.toml`). Before exiting, it appends the location and message of the panic, with the time, to the following file. Development builds write to the same file.

- macOS: `~/Library/Logs/io.github.kunonon.stelaro/panic.log`
- Linux: `~/.local/share/io.github.kunonon.stelaro/logs/panic.log` (under `$XDG_DATA_HOME` if it is set)
- Windows: `%LOCALAPPDATA%\io.github.kunonon.stelaro\logs\panic.log`

Only the time (UTC) and the location and message of the panic are written. On macOS and Linux the file is readable only by the user. Failing to write to the file does not change how the app exits. Panics before the app has finished being built (during startup) are not recorded.

About in Global Settings shows the date and time of the last entry (Last recorded crash) and "Show in folder", which reveals this file. A panic message can contain resource names and the like, so neither the UI nor the copied text includes the message or the file location.

## Changing the shape of the settings file

A file written by an old version is brought to the current shape through the migration steps when it is loaded.
A release that changes the shape of the file, such as by adding a field, renaming one or changing values, does the following four things.

1. Add a step to the end of `SCHEMA_MIGRATIONS` in `src/adapter/out/migrations.ts`. Set `to` to the version of that release (`version` in `src-tauri/Cargo.toml`).
2. Raise `CURRENT_SCHEMA_VERSION` in the same file to that version.
3. Update the types and default values in `src/domain/settings.ts` and the validation and serialization in `src/adapter/out/settings-file.ts` to the new shape. When adding a list that rejects duplicates, put the function that decides whether two items are the same in `src/domain/`, and use it in both the validation and `tidySettings` (the cleanup before saving).
4. Add the text written by the previous version, hardcoded, to `src/adapter/out/tests/released-shapes.test.ts`, and check that it can be read in the new shape. Do not regenerate the text from the current code with `serializeSettings` or the like, and do not rewrite existing texts. Regenerating them would rewrite the tests to match a change that breaks the shape, and you would not notice that old files can no longer be read.

The rules for writing steps are in the comments of `migrations.ts`.
The schema version has no serial number separate from the release version. An older version of the app does not read a file written by a newer version.
Even if the shape is the same, the previous version (0.4.0) does not read a file written by a patch release (such as 0.4.1). So if you go back to an older app version, it cannot read the settings file, shows the reason in a band at the top of the UI and runs with the default values. The same happens during development: once you change a setting even once on a working branch that has raised the version, the app on develop can no longer read that file.

When going back to an older app version, keep the settings file with the following steps. The steps differ depending on whether the version you go back to copies the original file on "Reset settings" (0.5.0 and later).

When going back to 0.5.0 or later:

1. Start the previous version. It does not rewrite a file it cannot read until you click "Reset settings" in the band. If you want to change settings in the previous version and save them, click "Reset settings". The original file is copied to `settings.json.unreadable-<time>` in the same place, and `settings.json` is rewritten with the default values.
2. After returning to the new version, close the app and then restore the copied file to `settings.json` (settings changed in the previous version are lost).

When going back to 0.4.x or earlier:

1. Close the app and copy `settings.json` to another place. The location is given in [Settings file](settings.md#settings-file), and also appears as `File: …` in the band shown when the contents are rejected.
2. Start the previous version. It does not rewrite a file it cannot read until you click "Reset settings" in the band. If you want to change settings in the previous version and save them, click "Reset settings". The file is rewritten with the default values, and the earlier settings are lost.
3. After returning to the new version, close the app and then put the copied file back in its original place.

## Bumping the release version

The app version is written only in `version` in `src-tauri/Cargo.toml`. The runtime version (`getVersion()`, the source of the version written to `schemaVersion` in the settings file), the version of the distributed packages and the version in About on macOS come from it. Do not write a version in `src-tauri/tauri.conf.json` or `package.json` (a version in `tauri.conf.json` would take precedence over `Cargo.toml`, giving two places to keep it).
cargo updates the version in `src-tauri/Cargo.lock` at the build after `Cargo.toml` is changed. `src/adapter/out/tests/version-consistency.test.ts` checks in `make check` that the version in `Cargo.lock` matches `Cargo.toml`, that `tauri.conf.json` and `package.json` have no version, and that the app version is not older than `CURRENT_SCHEMA_VERSION`.

`CURRENT_SCHEMA_VERSION` in `migrations.ts` is the version of the shape of the settings file, not of the app, so it is not kept in step with the version in `Cargo.toml`. Raise it to the release version only in a release described in [Changing the shape of the settings file](#changing-the-shape-of-the-settings-file). When the app version is older than `CURRENT_SCHEMA_VERSION`, the version written is raised to `CURRENT_SCHEMA_VERSION`.

Merging the release pull request tags the commit with `v<version>` (such as `v0.5.0`) and publishes the GitHub Release; see [Releasing](releasing.md). A tagged version is a released version.
Do not later add or rewrite a migration step whose `to` is a tagged version. Users already have files written by that version, so the shape of that version cannot be changed.

## Frontend structure

The code is split into layers to separate side effects from components.

```
src/
  main.tsx          # Creates the adapter/out implementations (ClusterApi, DesktopApi, SettingsStore) and passes them to App as ports. Only this file knows the implementations
  domain/           # The pure core (values and rules). No side effects; imports neither React, Tauri nor other layers. No UI dimensions such as px, layout calculations, or UI names given to saved values
  port/             # Interfaces. The boundary with side effects. Split by counterpart into ClusterApi, DesktopApi and SettingsStore
  adapter/
    in/             # UI side
      App.tsx       # Root of the UI. Receives ports as props. Components that call hooks per tab also live here
      hooks/        # State, and calls to side effects through ports
      components/   # UI components. Use only the custom components in ui/. Besides components, .ts files with UI-specific calculations (map layout, row height) also live here
      ui/           # Custom components. The only place that may use rendering libraries such as Base UI
    out/            # Port implementations. The only place that may use Tauri APIs
```

Tests go in the `tests/` directory of each directory.

Biome (`noRestrictedImports` in `biome.json`) checks the following 6 rules, and `make check` fails on a violation.

- Only `src/adapter/in/ui/` may import rendering libraries (`@base-ui/react`, `lucide-react` and so on).
- Only `src/adapter/out/` may import `@tauri-apps/*`.
- `src/adapter/in/` does not import `src/adapter/out/`.
- `src/adapter/out/` does not import `src/adapter/in/`.
- `src/port/` does not import React, rendering libraries, `@tauri-apps/*` or `adapter/`.
- `src/domain/` does not import React, rendering libraries, `@tauri-apps/*`, `port/` or `adapter/`.

Lint does not check the following points, so verify them when writing and reading code.

- The props of components in `ui/` do not expose types of rendering libraries.
- The list of rendering libraries in `biome.json` matches the libraries actually used.
- Nothing other than `main.tsx` imports both `adapter/in/` and `adapter/out/`.
- Only `hooks/` calls ports, and ports are not passed to `components/`.
- What `components/` imports from `hooks/` is only `import type` of types for props.
- `port/` does not import any package other than `domain/`.

Components in `ui/` are generated with shadcn/ui (Base UI version) and then modified. `shadcn` is in the dependencies of `package.json`, so its version is determined by the lockfile.

```sh
docker compose exec dev pnpm exec shadcn add <component-name>
```

After adding a component, do the following 5 things.

1. If the component brought a new rendering library (`cmdk`, `react-resizable-panels` and so on), add it to the list of rendering libraries in `biome.json`. The list appears in 5 places: the top-level setting, and the `overrides` for `src/adapter/in/**`, `src/adapter/out/**`, `src/port/**` and `src/domain/**`.
2. Format with `docker compose exec dev pnpm lint:fix`.
3. If the props of the generated component expose Base UI types (`XxxPrimitive.Props` and so on) as they are, redefine them as the standard attributes of the HTML element plus custom props. If the UI depends on props specific to Base UI, switching libraries would require changing every screen.
4. If `cn` is imported from `@/adapter/in/ui/lib/utils`, change it to `from "cn"`. The target of `aliases.utils` in `components.json` does not exist, and existing components use the `cn` package directly.
5. Change dark-theme fills `dark:bg-input/NN` (including `dark:hover:bg-input/NN` and the like) to `dark:bg-field/NN`. `--input` is the border color, and fills use `--field`. If you forget, `ui/tests/theme-contrast.test.ts` fails.

Write UI text in English. Capitalize the first letter of each word in screen names (Cluster Map, Operation Log, Global Settings) and menu items (such as New Tab). For other headings, buttons, accessible names and sentences, capitalize only the first letter. For an operation that is in a menu, use the same name on the button as in the menu. How to write kind names inside a sentence ("Pod port" and "Delete pod", for example) is not decided yet.

### Where to register a new feature

Write new content in a new file and add it to the following registration points.

- Detail pane sections: `hooks/useDetailSections.ts` and `components/ResourceOverviewPanel.tsx`. Only the latter decides the order of sections.
- Operations in the detail pane header: `hooks/useDetailActions.ts`. Pass operations that leave the resource through `leave`.
- Work screens in the detail pane (operations with two or more inputs or that show contents before starting, and User and Group permissions): `hooks/useDetailWorks.ts` and `components/DetailWork.tsx`.
- Detail pane tabs: `components/detail-tabs.ts`.
- Views of the list other than the table: `hooks/useListViews.ts` and `components/list-views/ListView.tsx`. "View" in the header appears only for kinds with a registration. Pass columns that are not in the API server's table in the shape of `components/extra-column.ts`.
- Center screens (the first rows of the list on the left): `TAB_VIEWS` in `domain/tabs.ts`, `components/center-screens.ts`, and `centerScreens` in `App.tsx`. For screens not restored at the next launch (Published Hosts and Helm Releases), do not add them to `TAB_VIEWS`; add them only to `CenterScreen` in `center-screens.ts`.
- Tool panes (panes that do not open a resource, like the add-resource pane): `Tool` in `hooks/useToolPane.ts` and `toolPane` in `App.tsx`. Put the contents in `components/tools/` and wrap them in `ToolPane`.
- Connection name menu and Connection Details: `hooks/useConnectionMenu.ts`.
- Status bar items: `items` passed to `OperationLogDock` in `App.tsx`. `components/StatusBar.tsx` decides the order.
- Global Settings sections: `components/GlobalSettings.tsx`. The frame is `components/settings/SettingsSection.tsx`.
- Locks on change operations in the detail pane: apply them with the reason from `LockReasonContext` in `components/read-only-text.ts`. Where namespaces vary, as in list rows, get it per row with `lockReason(access, namespace)`.
- Operations that change several resources in succession: send them with `hooks/useChangeQueue.ts`, of which there is one per tab. Going back to Read-only stops the rest from being sent. Make targets that cannot be sent yet wait with `hold` (check before sending) or `heldBy` (decide from the rejection response). To wait for each replacement one at a time, pass `follow` (how to read and how to judge) to `QueuedChange`. The reason it cannot start goes into `busy`, so use it as the button's reason.
- Work screens opened directly from the menu of a list row: `rowWorksOf` in `components/detail-tabs.ts`. Return the screen's values even before the object itself has been read (returning null closes the screen that was opened).
- Put the reading of HorizontalPodAutoscaler metrics and conditions only in `domain/autoscaler-status.ts`, the counting of ResourceQuota only in `domain/resource-quota.ts`, and LimitRange defaults and ranges only in `domain/limit-range.ts`.
- Notices about the current state of the cluster shown in result rows: the text goes in `components/follow-result.ts`, and the display order in `components/pane-result-order.ts`.
- Opening the add-resource pane with text passed in: pass `start` (`CreateStart` in `domain/create-start.ts`) to `create` in `hooks/useToolPane.ts`.
- Adding an operation other than inserting text to the search suggestions: add it to `SuggestionCommand` in `domain/search-suggest.ts`, pass the candidate to `lead` of `SearchBar`, and receive it in `onCommand`.
- Permissions needed for detail pane operations: `needs` of `DetailAction`. Those for tab operations are in `TAB_NEEDS` in `hooks/useDetailAccess.ts`. For an operation placed inside a section, set `section` of `DetailAction` to one of `rollout`, `resources` or `storage`.
- Columns added to the list that need a read: create a hook in `hooks/use<Kind>Columns.ts` and add it to `hooks/useListColumns.ts` and `components/list-columns.ts`.
- Things shown in the bottom area: `tabs` of `BottomPanel` in `App.tsx`.
- A forecast of what a save will do, read only on click: call the hook that does the read in `DetailPane` and pass it through `ForecastContext` (`usePolicyPreview` is the precedent).
- Grouping many requests into one Operation Log row: add `batch` (`id` and `label`), which Rust's `change_object` and `delete_object` receive, to the port arguments as well and pass it.
- Creating a document or file to hand to someone else: pass it through `redactText` and `redactObject` in `domain/redact.ts`.
- To add an MCP server tool, put it in `src-tauri/src/mcp_tools.rs`. Use a Client obtained through `reading`, and pass the output through `redact.rs` before handing it over. When changing the rules for redacting text, fix both the UI's `src/domain/redact.ts` and Rust's `redact.rs`, and add examples to `src/domain/tests/redact-cases.json`.
- Stages and guidance for connection failures: the stages are in Rust's `connect_failure.rs`, the text is in `domain/connect-failure.ts`, and `components/ConnectFailureNotice.tsx` renders them. Auth commands are in `auth_exec.rs`, cancellation in `attempts.rs`, and requests that wait until the server is reachable in `reachability.rs`.

Only one tool pane is shown at a time. If there is unfinished input, the app asks before closing it and before switching to another tool. It is shown on top of the detail pane, so closing a tool leaves the detail pane as it was.

Open URLs that came from outside through `hooks/useOpenLink.ts`.

Keys defined by the app are written in the table in `domain/keys.ts` (standard component behavior and the keys of the macOS Edit menu are not). The table records where each key is received, the keystroke per OS, and where it is not received. `reserved` marks a key that has been decided in advance but is not used yet. The macOS tab and window keys are also in the menu in `src-tauri/src/lib.rs`, and a test fails if they differ from the table. A test also fails when a key that the editor also receives collides with a Monaco default binding.

### Selecting and reading fields

When adding values to show in a section or column, do not add types or commands to Rust. Pass the fields to keep in `fields` to `readObjects` (list) or `readObject` (single item) of `ClusterApi`. Rust (`src-tauri/src/read.rs`) trims the fields before returning them to the UI. Lists are trimmed page by page.

- Write fields joined with `/` (`status/containerStatuses`). If there is an array along the way, the rest applies to each element (`spec/containers/resources`). Write a `/` contained in a key as `~1` (`metadata/annotations/example.com~1name`).
- Selecting only inside `metadata` in a list keeps the API server response from growing. Writing just `metadata` includes `managedFields` and is heavy, so write it deeper, as in `metadata/labels`.
- For a Secret, whatever is selected, the values in `data` and `stringData` are returned as null, and the `kubectl.kubernetes.io/last-applied-configuration` annotation is removed. Only `getResource`, used by the detail pane and Reveal, can read the values.
- The result comes back as `read` or `refused`. The `code` of `refused` distinguishes missing (404) from not readable (403 and so on). A 404 from `readObject` is not shown in red in the Operation Log; Result shows `404 not found`.
- To add fields to Pod rows in the list, add them to the list in `src/domain/row-fields.ts`. Added fields remain in the row's `object`. The same file records a guide to their weight at 5,000 items.
- On the UI side, use `hooks/useRead.ts`. Pass to `every` one of: when the section is opened (`open`), an interval (`10s`, `15s`, `30s`, `60s`), or on click (`press`). Nothing is read while it is not on screen. After a failure that cannot be retried, nothing is read until Refresh or Reconnect. The previous value remains after a failure.
- Build messages saying that something could not be read or was cut off at a limit with the functions in `src/domain/read-note.ts`.
- To check a referenced Secret, use `readSecret`. To extract references, use `referencesOf` in `domain/references.ts`.
- To read one item or a list from a section, use `hooks/object-reader.ts`; for storage kinds, `hooks/storage-reads.ts`; for kinds that exist only when the cluster has the API, `hooks/offered-kinds.ts`.
- To remember reads rejected for lack of permission and not resend them, use `hooks/held-refusals.ts`. To select another connected tab from inside the detail pane, use `hooks/useConnectedTabs.ts`.

How long to wait before re-reading in the background is decided in one place, `hooks/useAutoRefresh.ts`, from the interval of each screen and the refresh mode. The refresh mode (`auto`, `60s`, `paused`) is passed through the context of `hooks/useRefreshMode.ts`. `hooks/useRefreshModes.ts` holds the value per connection, and `App.tsx` passes it to the tab.

### CSP

`app.security.csp` in `src-tauri/tauri.conf.json` restricts what the UI can load to the same origin, IPC (`ipc:` and `http://ipc.localhost`), and `data:` images and fonts. Monaco and xterm.js insert `<style>` elements, so `style-src` includes `'unsafe-inline'`. When adding code that loads an external URL, change this setting to match, then launch an app built with `tauri build --debug` and check that no CSP violations appear in the console.

The Tauri permissions given to the UI (`src-tauri/capabilities/default.json`) are only those the UI uses. `core:default` is not used. Granted individually are `core:app:allow-version` (the version written to the settings file), `core:event:allow-listen` and `core:event:allow-unlisten` (macOS menu), `core:window:allow-set-theme` (color theme of the window frame), `core:webview:allow-internal-toggle-devtools` (the key that opens DevTools in development builds; distributed builds do not have the command at all), `core:webview:allow-set-webview-zoom` (zoom of the whole UI), `notification:allow-is-permission-granted` (checking whether OS notifications are allowed), and, from plugins, `opener:allow-open-url` (open in the browser; the scope restricts it to `http://` and `https://` URLs, so `mailto:` and the like are not opened), `opener:allow-reveal-item-in-dir` (show in the file manager), `dialog:allow-open` (dialog for choosing files and folders), `clipboard-manager:allow-read-text` and `clipboard-manager:allow-write-text` (copy and paste in the terminal).
The app's commands (those in `src-tauri/src/lib.rs` called with `invoke`) and receiving from a `Channel` are not subject to the permission check, so nothing needs to be added for them.
When `adapter/out/` calls a new Tauri API or plugin function, add the required permission to `capabilities/default.json` and check with a version built with `tauri build --debug`. Tests use fake ports, so they cannot detect a missing permission.
