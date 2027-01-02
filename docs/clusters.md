# Clusters and connections

This document describes how stelaro connects to Kubernetes clusters and what you can do with a connection.

## Connecting to clusters

A tab opened with "New Tab" in the tab bar first shows the cluster picker. Each tab has its own connection.
Under "Kubeconfig source", choose where the kubeconfig is read from, out of the following five sources.

- Default path: the file that the environment variable `KUBECONFIG` points to, or `~/.kube/config` if there is none.
  - When `KUBECONFIG` is unset, empty, or contains only empty entries, it is treated as not set, and `~/.kube/config` is read. If `~/.kube/config` does not exist either, this is not an error. The cluster picker shows where it looked and suggests choosing with File or Pasted text.
  - When `KUBECONFIG` lists several paths (separated by `:` on Linux and macOS, and by `;` on Windows), files that do not exist are skipped, and only the existing files are merged by the same rules as kubectl. The skipped paths are listed below the "Cluster" field of the cluster picker so that typos can be noticed (they are shown even when there are no candidates). If none of the listed files exists, the setting is wrong, and an error is shown. An error is also shown when a file exists but cannot be read (for example because of a syntax error). When a context, or the cluster or user it refers to, has the same name but different contents in different files, the definition in the file listed first is used, and both the file that was used and the file that was discarded are shown below the field.
  - When the files exist but contain no context, the picker says that the kubeconfig has no context and suggests reading another kubeconfig with File or Pasted text.
- File: the file selected with "Choose file…". Relative paths inside the kubeconfig (certificates, `exec` commands) are resolved against the location of that file.
- Folder: the kubeconfigs (files with `kind: Config`) directly under the folder selected with "Choose folder…". The files are listed separately without being merged, so contexts with the same name do not get mixed up. Files larger than 1 MiB are not read, and at most 500 entries are examined. Files that could not be read are shown with their names and the reasons. The selected folder is remembered, and next time it is read after its mark has been verified.
- Pasted text: paste the body of a kubeconfig and press "Load". The pasted contents are not recorded in the Operation Log. If you edit the text after loading it, no candidates are shown and you cannot connect until you load it again.
- WSL: select a WSL distribution on Windows to read `KUBECONFIG` or `~/.kube/config` inside it. On other operating systems this option is disabled, with the reason shown. A stopped distribution is started when it is read.
  - Certificate, key, and token files are read by converting their paths to the `\\wsl.localhost\<name>\…` share (they cannot be read on old versions of Windows 10 that lack this share name; a kubeconfig with embedded certificates is not affected).
  - `exec` commands run inside the distribution through `wsl.exe`. So that commands are found even when `PATH` is extended in a shell configuration file, they are passed through the user's shell (bash or zsh; sh for any other) as a login, interactive shell. The cluster picker shows the whole command, starting from `wsl.exe`, that is actually run. The values of `exec` `env` are not put in the arguments; they are passed through `WSLENV`.
  - The `cmd-path` of `auth-provider` (gcp) is not run inside WSL.

Switching the source empties the paste field. Pressing the button of the currently selected source again does not clear the selected file or the loaded candidates (Default path is re-read). Before a file is selected, and before pasted text is loaded, the "Cluster" field shows what to do next.

You choose what to connect to by kubeconfig context. The UI calls it Cluster, but it is a kubeconfig context. Typing in the Cluster field keeps only the candidates that contain all of the space-separated words. Recent, at the top, shows up to five targets that you connected to by hand, newest first (pasted kubeconfigs are not shown). Whichever one you choose, no command is run until you press "Connect". While partially typed text remains, you cannot connect, and Escape restores the previously selected target. The Cluster column of the Operation Log shows the same shortened name as the tab title (see the paragraph below), and you can read the full name by hovering over it or selecting the row. Pressing "Connect" connects and reads the version of the API server to confirm that it is reachable. If it is not, the reason is shown and you stay on the cluster picker. While connected, you cannot change the source or "Cluster".
The kubeconfig `exec` command run by "Connect" has no time limit (there is a limit when it is re-run after connecting; see [Reconnecting (Reconnect)](#reconnecting-reconnect)). What the command writes to standard error is shown below "Connecting…" in the order it arrives, and http and https URLs can be opened in the browser after you confirm. Standard output is credential data, so it appears neither on screen nor in the Operation Log. The standard error text is not kept in the Operation Log either. Pressing "Cancel" next to "Connecting…", or closing the tab, terminates the command and the processes it started. When the app was started from a terminal and the command can interact with that terminal, only the command itself is terminated. The gcp `cmd-path` neither shows its output nor is terminated midway.

When a connection fails, the app shows the stage where it stopped ("Auth command", "DNS", "TCP", "TLS", "API server"), the original error message, and what to check. When the stage cannot be determined, it shows "Could not determine where it stopped". When the authentication command fails, it shows the exit code and the last few lines of standard error.

When the API server could not be reached, "Connect when reachable" is shown. Pressing it sends requests without credentials, and without running the authentication command, at intervals that grow from 5 to 30 seconds. Once there is a response, or a failure that waiting will not change (such as a server certificate mismatch), the app checks that the kubeconfig has not changed and proceeds with a normal connection. When the authentication command fails, one request without credentials is sent, and if it does not get through, the same button is shown. Pressing "Cancel", choosing another target or source, or closing the tab stops the waiting.

For a context that uses a client certificate, the expiry date is shown. It says "Expires soon" when fewer than 30 days remain and "Expired" when the certificate has expired. The date is taken from the certificate when the kubeconfig is read. A certificate on a network path (UNC) is not read until you connect, and certificates returned by `exec` commands are not covered.

The tab title shows the name of the connected context. For names in the EKS form (`arn:aws:eks:<region>:<account>:cluster/<name>`) and the GKE form (`gke_<project>_<location>_<name>`), only the cluster name part is shown. You can read the full context name by hovering over it. A tab connected with a selected AWS profile has the profile name appended in the form "(prod-admin)".
When two or more tabs would have the same title, the API server host is added to the title (for example `kind-kind (127.0.0.1:52011)`). The host is that of the API server re-read from the kubeconfig when you pressed "Connect", so if the server in the kubeconfig was rewritten after the candidates were loaded, it is the host after the change. When the hosts are also the same, or there is no URL, a number in the order the tabs were opened is added (for example `kind-kind (10.0.0.5:6443) #2`). Because the numbers are determined by opening order, reordering tabs does not change which number belongs to which tab. For a tab with a host or number added, the same addition is made to the full name shown on hover and to the context name in the port forward list in the status bar.

A kubeconfig can specify arbitrary commands. If there is a command that may be used to connect with the selected context (`exec`, or `cmd-path` when `auth-provider` is gcp), the UI shows it before you press "Connect". Pressing "Connect" runs this command. When loading a kubeconfig you do not know, check the command before pressing it. The fact that it was run is recorded in the Operation Log.

- The authentication method is chosen in the same order as kube does, so `exec` is not shown for a user that has a token or the like. Arguments containing spaces are shown in quotes.
- The values of options whose names contain `secret`, `token`, `password`, or `key` (case-insensitive; names ending in `-dir`, `-file`, or `-path` are excluded because their values are paths) are masked as `***`. For `--client-secret=value` only the value is masked, and for `--client-secret value` the next word is masked. The Operation Log entry, and the error message when the command fails, use the same masked form. Because secrets are identified by option name, a secret passed by position without a name cannot be masked. The word following an option that takes no value (for example `--oidc-use-access-token`) may also be masked.
- If the kubeconfig is rewritten between loading the candidates and pressing "Connect", and the command has changed, including its masked values and `exec` `env`, the connection fails without running anything. A change to only a masked value is also detected. In that case, press Default path again, or choose the file again, to re-read it.
- While the saved gcp token is valid, the command is shown but not run, so it is not recorded in the Operation Log.
- When the command is `aws` and no profile is specified in its arguments or `env`, an "AWS profile" field is shown. Only the profile names are read from the AWS configuration files to build the choices. The selected value is passed to the command as `AWS_PROFILE` and is also added to the command shown in the UI and the Operation Log. Reconnect uses the same value.

Connections to a cluster go through the proxy given by `proxy-url` of the kubeconfig cluster or, if there is none, by the environment variable `HTTPS_PROXY` (`https_proxy`). http, https, and socks5 proxies are supported. Hosts listed in `NO_PROXY` do not go through the proxy.
On macOS and Linux, when the app is started from Finder, the Dock, or a desktop launcher, it starts your login shell once (the shell in the environment variable `SHELL`, with `-l -i`) and imports `PATH`, `KUBECONFIG`, and the proxy variables (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `ALL_PROXY`, and the lowercase forms of the same names). Values added in shell configuration files then apply to the PATH used to find exec commands, to the kubeconfig that is read, and to the proxy. If the shell does not finish within 5 seconds, the app starts without importing them (with a heavy configuration file, the window appears up to 5 seconds late). Variables that already have a value are not changed; for `PATH`, the entries present only in the value at startup are appended after the shell's value. Nothing is imported when the app is started from a terminal (such as with `make host`) or on Windows. Other variables (such as `AWS_PROFILE`) are not imported, so start the app from a terminal when you need them.

On macOS 15 or later, connecting to an address on your local network, such as a machine on the same Wi-Fi or Ethernet network, or a virtual machine on this Mac that has its own address, needs the Local Network permission. Loopback and VPN addresses do not need it. macOS may ask the first time and may refuse that first connection, so press "Connect" again after allowing it, or use "Connect when reachable". If it was denied, turn stelaro on in System Settings → Privacy & Security → Local Network. If stelaro is already on there but still cannot connect, turn it off and on again. Names ending in `.local`, and commands the app starts (such as `exec` plugins), need the same permission. Tools run from Terminal do not, so `kubectl` can work there while stelaro cannot connect. After an update, macOS may ask again or not recognize the earlier choice.

On Windows, a console window opens every time a kubeconfig exec authentication plugin (kubelogin, aws, and so on) is started. Turning on "Hide console windows of credential plugins" under "Connections" in "Global Settings" hides the windows from the next time a plugin is started. Even when hidden, instructions written to standard error during connecting and "Reconnect" (such as device codes) appear in the app. Turn it off when you use a plugin that asks for input in the console window, or one whose instructions you want to read when it is re-run after connecting.
This setting is shown on every OS, but it can be changed only on Windows (no windows open on other operating systems). The value is saved as `hideConsoleWindows` in the settings file.
It works by setting kube's environment variable `KUBE_RS_UNSTABLE_CREATE_NO_WINDOW` in the app process, and as `UNSTABLE` in the name indicates, it may change when the kube version is upgraded. When upgrading kube, check the variable name in `set_hide_console_windows` in `src-tauri/src/lib.rs` against kube's `client/auth/mod.rs`.

The map requires list permission for the range it reads (see [Cluster map](cluster-map.md#cluster-map)). Reading all namespaces requires cluster-wide list permission. Lists, search, and pod CPU and memory usage are read from the all-namespaces URL unless you have narrowed them with `namespace=…`. When narrowed with `namespace=…`, they are read from that namespace's URL (such as `/api/v1/namespaces/<namespace>/pods`), so permissions within that namespace are enough (see [Search](search.md#search) for the conditions under which a query counts as narrowed, and for how two or more namespaces are read). Events and child pods in the detail pane are read within the namespace of the target.

Reloading the UI (such as a full reload by Vite during development) closes all existing connections and also stops log following, terminals, file transfers, and port forwards. Tabs are restored from the settings file as at startup (see [Restoring the previous tabs](#restoring-the-previous-tabs) below). The settings file is written one second after a change, so a change made just before a reload may not be restored. During development, forwards and terminals have to be set up again every time Vite does a full reload.

Only one instance of the app runs at a time. Starting it again while it is running does not open a new window; the running window comes to the front. On Linux, without a session D-Bus, this check cannot be made, and a second instance starts.

### Opening from a terminal

Typing the following in a terminal opens a cluster picker tab with that target selected. If the app is running, the tab opens in the running window. The authentication command is only shown; it is not run until you press "Connect".

```sh
stelaro --context staging -n payments
```

- `--context`: the context to select. If omitted, current-context.
- `-n`, `--namespace`: the namespace to which lists are first narrowed after connecting. It is used only when you connect to the target that was passed.
- `--kubeconfig`: the file to read. Several files can be listed with the same separator as `KUBECONFIG`. If omitted, the `KUBECONFIG` of the terminal you typed in is used, or `~/.kube/config` if that is not set. Relative paths are resolved from where you typed the command.
- Even when you type `stelaro` with no arguments, if the terminal's `KUBECONFIG` differs from the default path of the running app, a cluster picker that reads that file is opened (on Windows, the terminal's `KUBECONFIG` is passed only when arguments are given).
- An unknown argument prints the usage and exits (exit code 2). `--help` and `--version` are also available.

If the app is not running, it runs directly in the terminal you typed in and occupies that terminal until it exits. To keep using the terminal, append `&` on macOS and Linux. On Linux without a session D-Bus, the request cannot be handed to the running window, and a second instance of the app starts.

Put the `stelaro` command on your `PATH` as follows.

- macOS: in a directory on your `PATH` (such as `/usr/local/bin/stelaro`), create a file with the following two lines and run `chmod +x` on it.

  ```sh
  #!/bin/sh
  exec /Applications/stelaro.app/Contents/MacOS/stelaro "$@"
  ```

- Linux: with deb and rpm, installing puts it on your `PATH`. With AppImage, create a symbolic link named `stelaro` in a directory on your `PATH`.
- Windows: add the folder that contains `stelaro.exe` to the environment variable `Path`.

### Opening an external terminal (Open in Terminal)

"Open in Terminal", in the connection name menu or the tab's context menu, opens a terminal app pointed at the target of that tab. Before opening it, a band shows the terminal app, the target, and the namespace. The namespace is the one the list is narrowed to, if it is narrowed to exactly one; otherwise it is the value of the context. Read-only does not apply to the terminal, and commands typed there are not recorded in the Operation Log.

The original kubeconfig is not rewritten. A small kubeconfig that contains only the context and namespace names is created and placed at the front of `KUBECONFIG`. `kubectl` and `helm` use the values of the earlier file, so both point to the same target. Running `kubectl config use-context` in that terminal changes only that terminal and leaves the original file unchanged. For bash, zsh, fish, sh, and PowerShell on Windows, the value is set after the shell configuration files have been read, so it stays in effect even if a configuration file changes `KUBECONFIG`. For other shells, the terminal shows how to check. If you connected with a selected AWS profile, `AWS_PROFILE` is set to the same value.

The created files are placed where only you can read them and are deleted when the terminal's shell exits. Files for terminals that are still open when the app quits are kept until those terminals are closed (deleting them while in use would make `kubectl` start using the original current-context). Files that could not be deleted are removed at the next startup.

A terminal cannot be opened in the following cases.

- Tabs with a pasted kubeconfig or a kubeconfig inside WSL. The menu shows the reason.
- The kubeconfig changed after you connected, and the context with the same name now points to a different API server, a different authentication command, or different proxy or TLS settings (the same settings that stop [Reconnect](#reconnecting-reconnect)).
- A file whose name cannot be listed in `KUBECONFIG` (on Linux and macOS, a name that contains `:`).

Choose which terminal app to open with "Terminal app" in Global Settings. Automatic uses the first one found.

Reading from WSL, opening from a terminal, and "Open in Terminal" have not been verified on real macOS or Windows machines.

### Marking connections

With "Connection Details…" in the connection name menu on the connection row, you can attach a mark (a name of up to 20 characters and a color) to a target. The mark appears on the tab, on the connection row, in confirmations such as Delete, and near the save and create buttons. While a marked target is Writable, the whole connection row takes the color of the mark.

- A mark is attached to the pair of context name and API server URL (without credentials). The app never guesses from the name whether a cluster is production.
- If there is a mark on a different API server under the same context name, the app tells you. You can copy it with "Use it here", but it is not carried over automatically.
- Marks for pasted kubeconfigs are kept only until the tab is closed.

### Your identity and permissions

The version of the API server is shown to the right of the connection name on the connection row. Pressing the connection name opens a menu.

- Connection Details…: shows the user name, UID, and groups as recognized by the API server, and the full version string. The identity is read when you open it (SelfSubjectReview; Kubernetes 1.28 or later).
- My Access: a table of what you can do in the selected namespace. It is not refreshed in the background, so press Refresh when your permissions change. When the API server cannot return all the rules, ask about them one at a time with Check on each row; if that still does not settle it, "Can't determine" is shown. Even an operation that is allowed may be rejected by an admission policy or a quota.

### Reconnecting (Reconnect)

"Reconnect" is shown on the top row inside a connected tab (the connection row, with the connection name on the left and Reconnect and the Read-only toggle on the right). Normally it is an unobtrusive icon-only button; hovering over it or focusing it shows "Reconnect" and a description. Pressing it re-reads the kubeconfig with the same source (Default path, selected file, or pasted text) and context that the tab connected with, and connects again with new credentials. When you have replaced an expired token or certificate in the kubeconfig, you can continue without closing the tab. The tab, the selected list, the search conditions, open panes, and unsaved edits stay as they are. The read-only state does not change either.

- The kubeconfig command (`exec`) is run only when it is the same as the one shown on screen when the tab connected. If the command has changed, reconnecting fails without running anything. It also fails without changing anything when the context has disappeared from the kubeconfig, when the context's API server has changed to a different URL, or when `proxy-url` (including a user name or password in it), `tls-server-name`, `insecure-skip-tls-verify`, or the CA (`certificate-authority`, including the contents of the file, or `certificate-authority-data`) has changed. The message names the settings that changed, without their values. This also applies when the cluster's CA was renewed. In all of these cases, check the settings and connect again in a new tab. Changed user credentials (token, client certificate, and key) do not stop reconnecting.
- The new credentials are used by requests made after you press it (lists, search, map, details, saving, and so on) and by the next TCP connection of a port forward. Port forwards are not stopped and continue on the same local port. TCP connections opened before you pressed it continue with the previous credentials.
- Open terminals (Shell, Attach, Debug) and file transfers in progress continue with the previous credentials. A running log follow continues as long as it stays connected and uses the new credentials from the next time it reconnects. A follow that could not reconnect because of an authentication failure recovers on the next attempt, within 30 seconds after you reconnect. A log follow that ended in failure is restarted automatically after you reconnect. Details that could not be read are read again (not while you are editing; use Refresh to re-read). If the detail body was read and only the events could not be, only the events are re-read, even while you are editing. CPU and memory usage (including usage whose refreshing had stopped because of a permanent failure) and the kinds available in the cluster (see [Resource list](resource-list.md#resource-list)) are also re-read, and the previous values remain on screen while they are being read. The map, and the list and all-kinds search that are displayed, are re-read once, and open watches are recreated. For lists and searches whose automatic refresh mode is Paused, only the ones that could not be read are re-read.
- While reconnecting, the button icon is replaced by a spinner and the button is disabled, and a band below the connection row says that it may be waiting for you to log in in a browser or terminal, with "Cancel". The band also shows the text that the authentication command wrote to standard error. "Cancel" also terminates the running command. On failure, the band shows the stage where it stopped, the reason, what to check, and "Dismiss". The band stays until you press "Dismiss" or reconnect again. Pressing "Cancel" or "Dismiss" moves focus to Reconnect on the row. On success, "Reconnected" is shown on the row for 4 seconds.
- When the API server rejects the credentials (401 Unauthorized), then while that tab is selected, "Credentials rejected (401 Unauthorized)" is shown to the right of the connection name on the connection row, and Reconnect changes to a button with a label and a warning-colored border. No band is shown, so the list does not move. The same notice appears no matter which list or detail view was rejected. A tab that is not selected gets a warning mark on its title. For screen readers, the title name is unchanged and "credentials rejected" is conveyed as its description. When a response that passed authentication arrives (including 403 and the like), the notice and mark disappear and the button returns to its original form. If "Reconnect" fails for a reason other than 401, that alone does not change the form of the button (because when the command or context has changed, pressing it again will not succeed).
- When a client certificate has fewer than 30 days left or has expired, the connection row says so. When a request is rejected with 401 and the certificate has expired, it adds that this is likely the cause.
- The kubeconfig authentication command (`exec`, or the gcp `cmd-path`) is run once for each connection and each "Reconnect". When the command returns a token with an expiry, it is run again on the first request after the point 60 seconds before expiry. A client certificate returned by the command is not obtained again automatically, so press "Reconnect" when it expires.
- If a re-run after connecting fails even once, or does not finish within 25 seconds, the app stops sending requests for that connection and does not repeat the command (so that a login screen does not open, and failures do not repeat, every time a list is re-read). The connection row shows "Sign-in required" and the reason, and the title of a tab that is not selected gets a warning mark. For screen readers, "sign-in required" is conveyed as the description of the title. The reason is kept to one line, and the full text appears when you hover over or focus Reconnect. Lists keep showing what was last read. The notices for logs, YAML, Events, search, and so on do not repeat the same reason and show only "Sign in and reconnect". Pressing "Reconnect" runs the command again.
- The command is not stopped after 25 seconds. If the command later succeeds, for example because you finish a browser login, the notice disappears without pressing "Reconnect", and what could not be read is read again. The first time after expiry, there is no way to tell before running the command whether a login is required, so it is also run for a background refresh. Requests also stop when the command fails because of a temporary network failure, so use "Reconnect" to recover. Requests that were not sent while stopped are not recorded in the Operation Log. The request that caused the stop remains as a failure.
- If the subscription that reports unusable credentials (401 and authentication command failures) could not be started, tabs get no mark when credentials become unusable, so a band at the top of the screen says so and gives the reason. "Reconnect" can still be pressed.
- The body of Pasted text stays in memory until the tab is closed (so that it can be re-read when reconnecting). It is not saved to the settings file.

### Restoring the previous tabs

At startup, the cluster tabs that were open last time are restored in the same order, with the same tab selected. A tab that connects successfully starts with the previous search text and the previous choice of list or map. A tab connected to a different target from before does not use the remembered search and screen. The Global Settings tab, pane widths, list sorting, the detail pane, and terminals are not restored. Read-only is always the starting state.

The search text may contain namespace or application names, and it is stored in the settings file as is. kubectl commands, and text that contains `--token` or `--password`, are not remembered.

A restored tab connects automatically only when the target can be confirmed to be the same as last time. It counts as the same when the whole connection definition is identical to what it was at the last connection. The definition includes the source (default path, file path, or WSL distribution), the context name and fields, the fields of the cluster that the context points to (API server URL, `proxy-url`, `tls-server-name`, `insecure-skip-tls-verify`, CA, and so on), and the fields of the user (the exec authentication command with its arguments and environment variables, token, paths of certificate and key files, and so on). If any of these changes in the kubeconfig, the tab does not connect automatically. With methods that rewrite the token in place (such as old gcp or oidc setups that rewrite the `auth-provider` values in the kubeconfig when they expire), automatic connection stops every time they are rewritten. In that case, press Connect on the cluster picker.

The comparison is made in Rust, which re-reads the kubeconfig and compares it just before connecting (before running the exec command). If it does not match, it stops without running the command. Only a value made with a per-machine key (the verification key described in [Settings file](settings.md#settings-file)) is saved; neither the contents of the kubeconfig nor tokens are written to the settings file.

When the tab to be restored was reading from a file, the file path is also saved with a mark made with the key. At startup, Rust verifies the mark before reading the file. When the mark does not match (the path in the settings file was rewritten, or the key was recreated), or there is no mark (the file was written by a version from before marks were written, or written by hand), the file is not read; the tab starts on the default path cluster picker and shows the reason. Even if some tabs have no mark, the rest of the settings file is read as usual. When the tab was reading a kubeconfig inside WSL, the distribution name is marked in the same way, and the distribution is not started until the mark is verified. A tab opened by passing several files from a terminal saves the whole list of paths as a single path.

When a tab does not connect automatically, it is restored on the cluster picker with the reason.

- A pasted kubeconfig contains secrets, so it is not saved. You are asked to paste it again.
- The kubeconfig file is missing or cannot be read, or the context is gone.
- The file's mark cannot be verified. The tab starts on the default path cluster picker, so select the file again.
- The WSL distribution's mark cannot be verified. The tab starts on the default path cluster picker, so select WSL and the distribution again.
- It was saved with an AWS profile specified, but the kubeconfig now specifies the profile itself or no longer runs `aws`.
- The target changed (any part of the definition above). Check the command shown on the cluster picker and press Connect.
- It cannot be checked whether the target is the same as last time (there is no verification key, the key could not be read and was recreated, or you denied permission to use the keychain on macOS).
- You pressed Cancel on the automatic connection at the previous startup. A cancelled tab does not connect automatically from the next startup on. If you connect it by pressing Connect, it connects automatically again from the startup after that.

When you press Connect by hand, Rust also checks that the whole connection definition in the re-read kubeconfig (the same fields as for automatic connection) is the same as when the candidates were loaded. The value used for this check is made with a key that lives only while the app is running, and it is not saved. If the command, the API server, proxy-url, the CA, TLS settings, or any user field was rewritten between loading the candidates and pressing Connect, the app stops without running anything. It then reloads the candidates and shows `"<context>" changed in the kubeconfig after it was loaded, so nothing was run.` The context that was selected stays selected if it is among the reloaded candidates.

Multiple tabs connect one at a time in tab order, so that authentication that opens a browser, such as kubelogin, does not run concurrently. If you change the source or context, or press Connect or Cancel, while a tab is waiting, its automatic connection is abandoned. When the setting to hide console windows is on (Windows), connecting starts after the setting has taken effect.

### Comparing workloads (Compare Workloads)

"Compare Workloads…" in the connection name menu on the connection row matches the Deployments, StatefulSets, DaemonSets, and CronJobs of two places (another tab, or another namespace in the same tab) by kind and name, and shows their images and replica counts side by side.

- At first only the rows with differences are shown. Rows that cannot be decided because one side could not be read are not counted as differences and are listed separately as "cannot be compared".
- Images are compared by the text written in the manifest. Opening a row reads the image digests of the running pods and marks different digests under the same tag. A mark can appear just because the node platforms differ.
- Replica counts are not compared for DaemonSets and CronJobs.

### Letting local AI tools read a cluster (MCP Server)

"Start MCP Server…" in the connection name menu starts an MCP (Model Context Protocol) server that lets tools read only the cluster of the selected tab. It is not running by default. You cannot start it until you have read what is handed over and what cannot be masked, and checked "I understand …".

- Tools get only the list of kinds (`list_kinds`), the list of resources (`list_resources`), a single resource (`get_resource`), and events (`list_events`). The tail of logs (`read_logs`) is added only when you select "Pod logs". Even on a Writable tab, there is no tool that changes the cluster. The Rust side also rejects requests other than GET, and exec, attach, port forward, and proxy requests.
- The kubeconfig and credentials are not handed over. Tools are not told about other tabs either. They can read only what the user of that connection can read.
- With "Copy configuration with token" you can copy the JSON to paste into the tool's settings. The port number in the URL and the token change every time the server is started. The token is not shown on screen and is kept neither in the settings file nor in the Operation Log.
- "1 MCP server" in the status bar shows the running servers, what is being handed over, and what was last read. Pressing it opens a list, and pressing "Last read: …" in it moves to that row in the Operation Log. Reads are shown as "MCP read", and up to 500 are kept, separately from changes and failed reads.
- Pressing "Stop", closing the tab, or quitting the app stops the server and also disconnects connected peers and reads in progress. After stopping it, remove this configuration on the tool side (another program may listen on the same port number).
- Once the authentication command has failed, tool reads do not run it until you recover with "Reconnect". Even when it succeeds, it is run for tool reads at most once per minute.

What is masked (the same at any depth, including kinds that contain other resources, such as ManifestWork and List):

- All Secret values and annotations. A Secret body written as YAML or JSON inside a string is masked by masking the whole string.
- Annotations that copy the applied manifest, such as `last-applied-configuration` (regardless of kind).
- Values recognizable as secrets by name or shape (`DB_PASSWORD`, `AccountKey`, `--token`, JWTs, private keys, `ghp_…`, passwords and tokens in URLs, `Cookie` and `X-Auth-Token` headers, and so on). When the value of such a name starts with `[` or `{`, everything up to the matching bracket is masked, and so are the lines indented below a name with no value on its line or with `|` or `>`.
- ConfigMap values, and values written directly into environment variables (`env`, `envVars`, `extraEnv`, `environment`, and so on). Selecting "ConfigMap and environment variable values" hands them over, but values that look like secrets, `binaryData`, and Helm release records stay masked.
- The last message of a terminated container (`terminated.message`). It can contain the tail of the log, so it is handed over only when "Pod logs" is selected.

Other secrets cannot be recognized. They may remain in command arguments, annotations, custom resources, event messages (which can contain probe output), logs, and the values you chose to hand over. ConfigMap and environment variable values written inside strings, and last container messages that other products copy into their own status (such as Argo Workflows), are also passed on. The tool that receives the data may send what it reads to an external company.

The server listens only on a free port on `127.0.0.1`. For each request it checks Host, Origin, and the token in that order: a different Host (DNS rebinding) or a request with an Origin (a browser page) is rejected with 403, and a request without a token or with a wrong token is rejected with 401. Limits are 120 requests per minute, 16 concurrent connections, 4 concurrent reads, and about 100 KB and 500 items per response; when a response is cut off, this is reported in a separate field (`truncated`), apart from the text from the cluster. A connection that sends no token is closed after 5 seconds, and when the slots are full, the oldest ones are closed first.

The server speaks protocol versions 2026-07-28, and 2025-11-25 and 2025-06-18, which start with `initialize`.
