<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" alt="stelaro icon">
</p>

# stelaro

A desktop app for managing Kubernetes clusters from your kubeconfig. Built with [Tauri 2](https://v2.tauri.app/) (Rust) and React.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/cluster-map-dark.webp">
  <img src="docs/images/cluster-map-light.webp" alt="The cluster map with postgres selected: arrows show that only the api and worker workloads can reach it, and one failing workload is marked in red">
</picture>

## Features

- **Read-only by default** — new cluster tabs open read-only. The Rust backend, not the UI, refuses operations that change a read-only cluster.
- **Several clusters at once** — one tab per connection, with marks to tell them apart, search across every open cluster, and workload comparison between clusters.
- **Resources** — list, filter, search and edit any kind, including custom resources. Usage, rollout progress and the reason a pod or workload is not ready are shown next to it.
- **Cluster map** — a map of workloads that shows which pods can reach each other under their NetworkPolicies, and traces the route from a Service, Ingress or URL to a pod.
- **Pods** — follow and search logs, open terminals, forward ports, transfer files, evict, resize or isolate.
- **Argo CD, Flux and Helm** — application and sync status, where a Flux chain is stuck, and Helm releases.
- **Operation Log** — every request the app sends to the Kubernetes API, as it happens.

See the [documentation](#documentation) for what each part does.

## Screenshots

The list shows usage against requests and limits, and marks what needs attention.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pod-list-dark.webp">
  <img src="docs/images/pod-list-light.webp" alt="The pod list with CPU and memory usage bars and a failing pod highlighted">
</picture>

The detail pane says why a pod is not ready, with the last log lines of the run that failed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pod-diagnosis-dark.webp">
  <img src="docs/images/pod-diagnosis-light.webp" alt="The detail pane of a failing pod with its exit code, last log lines and warning events">
</picture>

Logs are followed live, with a histogram of lines over time.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logs-dark.webp">
  <img src="docs/images/logs-light.webp" alt="The log view of a pod, streaming, with search and a histogram of lines over time">
</picture>

## Install

stelaro is released for macOS 13.3 or later, as a universal app for Apple silicon and Intel.

1. Download the `.dmg` from the [latest release](https://github.com/kunonon/stelaro/releases/latest).
2. Open it and drag **stelaro** to **Applications**.
3. Allow the first launch. The app is not notarized by Apple, so macOS blocks it once: try to open it, then go to **System Settings → Privacy & Security** and click **Open Anyway**.

To remove the app and its data, see [Uninstalling on macOS](docs/settings.md#uninstalling-on-macos).

Windows and Linux builds are not published. The code is written to be cross-platform, and development happens on Linux in a container, but only macOS is released.

## Documentation

| Page                                                     | Contents                                                                            |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Connecting to clusters](docs/clusters.md)               | kubeconfig, authentication, launching from a terminal, reconnecting, the MCP server |
| [Navigation](docs/navigation.md)                         | Tabs, history, keyboard shortcuts, zoom                                             |
| [Resource list](docs/resource-list.md)                   | Columns, usage, automatic refresh, bulk operations                                  |
| [Search](docs/search.md)                                 | Query syntax, searching every open cluster                                          |
| [Cluster map](docs/cluster-map.md)                       | Status, reachability, Argo CD, published hosts, Helm releases                       |
| [Detail pane](docs/detail-pane.md)                       | Diagnosis, related resources, route tracing, permissions                            |
| [Changing resources](docs/changing-resources.md)         | Editing manifests, creating, scaling, deleting, draining                            |
| [Logs and terminals](docs/logs-and-terminals.md)         | Following and searching logs, shells, debug containers, temporary pods              |
| [Pod operations](docs/pod-operations.md)                 | Deleting, evicting, resizing, port forwarding, file transfer                        |
| [Operation Log and notifications](docs/operation-log.md) | What was sent to the cluster, missing permissions, notifications                    |
| [Settings](docs/settings.md)                             | The settings file, read-only mode, updates, stored data, uninstalling               |
| [Development](docs/development.md)                       | Running the app, code structure, changing the settings format                       |
| [Releasing](docs/releasing.md)                           | Branches, CI, how a release is made                                                 |

## Development

Development happens in a container; the host needs only Docker.

```sh
make up      # start the app and a development Kubernetes cluster (k3s)
make url     # print the URL that shows the app's screen in a browser
make check   # lint, type check, tests, and the Rust checks
make down    # stop everything
```

The first `make up` takes about 10 minutes because it builds the Rust side. To run the app on your own screen instead, use `make host`; it needs Node.js, pnpm and Rust. See [Development](docs/development.md).

## Contributing

Issues and pull requests are welcome, in English. Branch from `develop`, make sure `make check` passes, and open the pull request against `develop` with a [Conventional Commits](https://www.conventionalcommits.org/) title (`feat: ...`, `fix: ...`): the prefix decides where the change appears in the release notes.

Report security problems privately, from **Report a vulnerability** in the [Security tab](https://github.com/kunonon/stelaro/security), not in an issue.

## License

stelaro is released under the [MIT License](LICENSE). Some source files contain code adapted from other projects, which stays under their licenses (Apache-2.0, MIT and ISC). They are listed in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt). The released app also contains third-party libraries and the Geist font (SIL Open Font License 1.1). Their licenses are in `stelaro.app/Contents/Resources/THIRD_PARTY_LICENSES.txt`.
