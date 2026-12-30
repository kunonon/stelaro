# Searching resources

This document describes how to use the search box to filter lists and find resources within and across clusters.

## Search

Filter lists with the search box at the top of the tab. Pressing `/` moves into the search box. While you are outside the search box, a `/` hint is shown at the right end of the input. The magnifying glass, and the × that restores the default, are inside the input. Pressing `?` to the right of the input shows a syntax cheat sheet.

The text in the search box is the whole of the filter. By default it contains the kind you are viewing, as in `kind=Pod`.
If the kubeconfig context specifies a namespace, the search box right after connecting is `kind=Pod namespace=<that namespace>`, so that the pods of that namespace are read from the start (just as `kubectl` uses the context's namespace). This default is put in only once, right after connecting; after you delete `namespace=` or restore with ×, it is never put back on its own. To see all namespaces, delete `namespace=…`.
In lists of kinds without a namespace (such as Nodes), all rows are shown without applying `namespace=…` (the same as `kubectl get nodes -n <namespace>`). The text in the search box is kept, so the filter comes back when you return to Pods and the like.

Entering the search box shows suggestions. Just choosing a field (Namespace, Kind, Status, and so on) and then a value adds a condition, and you can go on to choose the next one. Suggestions can also be chosen with the arrow keys and Enter.
Pressing Enter while no suggestion is highlighted closes the suggestions and moves to the current row of the results table (from there, move between rows with ↑ ↓ and open with Enter). While the results have not caught up with the search text, and when there are no rows, you stay in the search box. This includes while switching kinds, while typing the value of `kind=` (while `kind=Dep` or a typo remains at the end), while loading, and while checking that a name missing from a cut-off Namespace list exists. A held-down Enter does not move there.
Keys pressed during IME composition for Japanese input (the Enter that confirms the conversion, and arrows and Tab during conversion) are used neither to operate suggestions nor to move to the results. Text being composed only appears in the search box; until it is confirmed, there is no filtering, no switching of kind or namespace, and no re-reading.

You can also write queries by hand.

| Syntax                  | Meaning                                                              |
| ----------------------- | -------------------------------------------------------------------- |
| `nginx`                 | Contained in any column. Case-insensitive                            |
| `namespace=kube-system` | The field matches                                                    |
| `name:core`             | The field contains                                                   |
| `deleting=true`         | Being deleted (`false` means not being deleted)                      |
| `restarts>5`, `age<15m` | Greater or less than a number or elapsed time (`>`, `>=`, `<`, `<=`) |
| `label:app=web`         | The label value matches                                              |
| `label:app`             | Has a label with that key                                            |
| `a b`, `a AND b`        | Matches both                                                         |
| `a OR b`                | Matches either                                                       |
| `NOT a`, `-a`           | Does not match                                                       |
| `( … )`                 | Grouping                                                             |
| `"a b"`                 | A single word containing a space                                     |

- Fields are `kind`, `namespace` (can also be written `ns`), `name`, `label`, `deleting`, and the column names of the list (`status`, `ready`, and so on; the hidden `node`, `ip`, and `images` can also be written). Column names ignore case, symbols, and spaces (Up-to-date can be written `uptodate`).
- `label:` uses `:` but means that the value matches. Keys and values are case-sensitive, as in `kubectl`. A label with an empty value is written `label:app=""`. `NOT label:app=web` also matches rows that have no `app` label.
- Greater-than and less-than comparisons use the values shown in the table. Rows whose cells cannot be read as a number or elapsed time (`0/1`, empty) do not match. A comparison without a unit, such as `age<15`, and `restarts>abc` are read as if absent, and a hint is shown.
- `images:` applies to the images of containers and init containers for pods, and to the Images column for Deployments and the like.
- For annotations shown as columns, you can narrow to rows whose value matches with `annotation:<key>=value`, and to rows that have the annotation with `annotation:<key>`.
- The value of `kind` can be written as any of `Pod`, `Pods`, `pods`, and the short names in the SHORTNAMES of `kubectl api-resources` (`po`, `svc`, `cm`, `deploy`, and so on). Kinds found in the cluster (such as CRDs) can also be written by kind, plural, or short name. Appending a group to the plural, as in `kind=clusters.cluster.x-k8s.io`, points only to the kind of that group. When a kind with the same kind name exists in another group, the app first checks whether the text is the same as a display name (the name shown in the left list: with the group added, as in `kind="Middleware (traefik.io)"`, or, for fixed kinds, `Services`), and if so, it points to that kind. For a kind name, plural, or short name that matches no display name, the kind you are viewing is looked at first (writing `kind=services` while viewing Knative's Service switches to the fixed Services, because it matches that display name).
- `AND`, `OR`, and `NOT` are written in uppercase. A lowercase `or` is searched as plain text. When you type it in lowercase, a suggestion to change it to uppercase appears. If there are words around it, the hint below is also shown.
- Precedence is `NOT`, then `AND`, then `OR`. `namespace=shop web OR db` is read as `(namespace=shop AND web) OR db`.
- However, a `kind=x` written at the start applies to all the conditions that follow. `kind=Pod web OR db` is read as `kind=Pod (web OR db)`.
- An `x:y` with an unknown field is searched as a string (so that you can search for `nginx:1.27`).
- You can also put `-` before a quoted word, as in `-"a b"` or `-name="a b"`. To search for `-` itself, write it inside quotes, as in `"-a"`.

For input that may not be read the way you wrote it, a hint is shown at the bottom edge of the suggestion box in place of the one-line syntax description. Filtering is not stopped; the text is searched as written. Only the first hint is shown. When there are no suggestions, a box with just the hint is shown.

- An `x=y` that is not a field (such as `stauts=Running`): it says that `x=y` is searched as a string. This is shown only for a search with a decided kind, once the list of the kind you are viewing has finished loading. This is because while switching kinds it would be judged by the columns of the previous kind, and in an all-kinds search the columns are not all available until loading finishes. It is not shown for `x:y`.
- A lowercase `and`, `or`, or `not` (such as `web or db`): it says that it is searched as a string and suggests writing it in uppercase. `and` and `or` are reported only when there are words on both sides, and `not` only when there is a word after it. Words inside quotes are not reported.
- An unclosed quote: it says that everything to the end becomes one word.
- Unreadable comparisons and forms that are not valid labels (such as `label:app!=web`): it says that an unreadable comparison is read as if absent, and that an invalid label matches no row. The label hint appears after you finish writing.
- Unclosed parentheses and unmatched closing parentheses are harmless, so there is no hint.

The search range depends on whether the query settles on a single kind.

- Settled (the default `kind=Pod`): shows the list of that kind and filters it with the remaining conditions. When you change the value of `kind=` to another kind, it switches to the list of that kind 0.3 seconds after you stop typing (it does not switch at `kind=PersistentVolume` while you are typing `kind=PersistentVolumeClaim`). Until it switches, the previous list stays unfiltered. Choosing a kind from Kind in the suggestions waits the same time. Choosing a kind in the left list switches immediately.
- Not settled (`kind=x` deleted, or `kind=a OR kind=b` written): searches all kinds. It searches those of the cluster kinds checked when the tab was opened that can be listed (the preferred version of each API group). Events (core and `events.k8s.io`) and `metrics.k8s.io` are not included. While the kinds are being checked, and when they could not be checked, only the fixed kinds are searched, and the results say so. When some API groups could not be read, the groups that were not searched and the reasons are shown.
- While nothing is written, and while the value of `kind=` is being typed, the list you are viewing stays displayed.
- When you finish writing an unknown value in `kind=` (by following the value with a space or another word), then shortly after you stop typing, a "No kind named …" notice is shown in place of the list, so that it does not look like the result of filtering a list of another kind. If the kinds are still being checked, it also says so. At this point, the kinds of the cluster are re-read, once per word.

Choosing a kind in the left list rewrites only the `kind=` part and keeps the other conditions. Choosing a kind from Kind in the suggestions does the same. When a kind with the same kind name exists in another group, the display name is written so that it points only to the chosen kind (`kind="Middleware (traefik.io)"`, or `kind=Services` for a fixed kind). The default text restored by × is written the same way. Conditions that write the kind in another form, such as `kind:pod`, `NOT kind=Pod`, or `-kind=Pod`, are removed, and other conditions (such as `namespace=…`) stay as written. If the whole query is a single OR such as `kind=a OR kind=b`, it is replaced by a search of just the chosen kind.
The × at the right inside the search box restores the default of the kind you are viewing (just `kind=x`).

All-kinds results are shown kind by kind, as tables with the same columns as that kind's list (the same presentation as `kubectl get all`).

The search range can also be switched with a button to the right of the search box. Both only rewrite the text in the search box and keep no other state.

- While a search with a decided kind is filtering and has found at least one item, "Search all kinds" is shown. Pressing it removes only `kind=` and searches all kinds with the same conditions. When nothing is found, the same button is shown in the body of the list.
- During an all-kinds search, "Search Pods only" is shown for the kind you are viewing (the kind last shown in the list by choosing it in the left list, writing `kind=`, or choosing it from Kind in the suggestions). Pressing it returns to a search of just that kind, with the same conditions.
- Pressing either button replaces it with the other button or makes it disappear, so focus is moved to the counterpart button that took its place (or to the heading if it has not appeared yet). When the switch happens by typing in the search box, focus is not moved.

The number of results of a filtered list or an all-kinds search is announced with the same text as the heading ("3 of 12 items", "12 matches"). It is announced only once, when 0.5 seconds have passed since the search text last changed and the results have caught up with the text. If the count changes afterwards because of a background re-read, it is not announced. It is not announced for a list that has no condition other than the kind and the namespace the list was read in (the URL narrowed by `namespace=…`, including the default of the context's namespace), which is the case right after restoring the default or just choosing a kind in the left list, nor while the unknown-kind notice is shown. When you move from the map to a list with "Show resources", it is also announced after the move. If a hint described above is shown, it is read after the count.

Right-clicking a row in a list and choosing "Show resources in <namespace>" rewrites the search box to `namespace=…` and searches all kinds for resources in that namespace. In the detail pane, "Actions" in the heading has the same item. Because this item closes the pane, if there are unsaved edits, open terminals, or files being transferred, you are asked first, and choosing to close closes the pane and shows the resources of that namespace.

Lists follow continuations and read up to 5,000 items per kind (500 at a time, at most 10 requests). If a continuation fails partway, the list shows an error and keeps the previously read table (a partial result is never shown as the whole). For kinds with more than 5,000 items, narrow with `namespace=…` or `label:key=value`, or, for pods, `node=…`.

- Limiting the namespace with `namespace=…` narrows the range read from the API server, both in all-kinds searches and in searches with a decided kind (such as `kind=Pod namespace=shop`). Two or more are written `(namespace=shop OR namespace=blog)`; choosing namespaces one after another from the suggestions produces this form. With one, it is read from that namespace's URL. With two or more, a search with a decided kind reads from each namespace's URL (up to 5,000 items each), while an all-kinds search reads from the all-namespaces URL and filters on screen, reading per namespace only the kinds that were rejected. When those per-namespace requests exceed 100, they are not re-read automatically. Other conditions filter within the loaded rows. However, for a list cut off at 5,000 items, `label:` that applies to the whole query and `node=…` for pods are passed to the API server and the list is re-read, so the rows further down are included. Only conditions you have finished writing (followed by a space or another word) are passed; conditions inside `OR`, `NOT`, or parentheses, and `node:…`, are not passed. If nothing is found with a condition not yet passed, "No matches in the first 5,000 items. Press Enter or add a space to search the rest." is shown. Kinds without a namespace (such as Node and Namespace) are not read in an all-kinds search narrowed with `namespace=…`.
- The range is narrowed only when all the names written are in the Namespace list. A `namespace=ku` still being typed does not narrow it. When the Namespace list is cut off or cannot be read, it is decided as described in the two items about these cases below.
- When a list cut off at the limit is filtered, the count is shown in the form "3 of the first 5,000 items". In an all-kinds search, kinds of which only the first part was searched are reported as "Pods (first 5,000)" (when read per namespace, "Pods in ops (first 5,000)"), and if nothing matches, "No matches in the items searched" is shown. The results of an all-kinds search show all rows found, and the count is shown in the form "12 matches".
- While filtering a list cut off at the limit, "Search all items" is also shown. Pressing it reads the list from the start, page by page, to the end and shows only the rows that match the conditions (up to 5,000). You can stop it with "Stop". This result is not re-read automatically. Pressing Refresh, changing the kind, range, or search text, or changing a resource in this tab returns to the ordinary list.
- On a cluster with more than 5,000 namespaces, where the Namespace list is cut off, once you finish typing a name that is not in the list, the Namespace of that name is read to confirm that it exists before narrowing.
- When the Namespace list cannot be read, for example for lack of permission, then 0.3 seconds after you finish typing the name in `namespace=…`, the list is read narrowed to that name without checking it. With a mistyped name, the result is that nothing matches. Until it is narrowed to that name, the previous filter stays and nothing is re-read.
- On a connection where the Namespace list was rejected with a failure that re-reading will not fix (4xx except 408 and 429, such as lack of permission), the list is not re-read even when you enter the search box again. When it could not be read because of 5xx, a communication failure, or a timeout, it is re-read the next time you enter the search box.
- When nothing matches in a search with a decided kind, a message such as "No matches in Pods" is shown, with a button to search all kinds and a button to clear the filter.
- In an all-kinds search, when some kinds cannot be read for lack of permission, a message such as "Not allowed to list Jobs, Secrets." is shown. With four or more kinds, only the count is shown, and opening it shows the names and reasons. Rejected kinds are not re-read automatically; they are re-read with Refresh and the like. When every namespaced kind is rejected, a field for typing a namespace name to open is also shown.
- When some kinds cannot be read for another reason, kinds with the same reason are grouped and shown in the form "Could not search: Jobs, Secrets (reason)". For a kind that has results read earlier, those results are kept, with the time they were read. When there is a kind that could not be read, "No matches" is not shown.

"Show app" in "Actions" uses the `app.kubernetes.io/instance` label (or `app.kubernetes.io/part-of` if there is none) to search all kinds for resources of the same app in the same namespace. It is not shown when neither label is present. In Labels in Overview, the magnifying glass button to the right of a value searches for resources that have that label.

Typing just an IP address into the search box (you may leave `kind=…` and `namespace=…` in place) shows "Find owner of 10.42.1.17" at the top of the suggestions. Choosing it searches once, by exact match, for the pod, Service, or Node that currently has that IP, and shows the results with the matched field. Finished pods are shown separately, and kinds that could not be checked are shown with the reason. When not all namespaces can be read, only the namespaces in the search range or the context's namespace are checked, and that range is stated.

You can save the current search under a name. In a search with conditions written, "Save this search…" appears at the end of the suggestions. When the search box is empty, or has only a kind and namespace, saved searches are shown under "Saved" at the top of the suggestions. If a saved search has no `namespace=`, the current `namespace=` is kept when you recall it. Rename and delete them from "Manage saved searches…". Saved searches can be recalled in the tab of any cluster.

On a connection where the Namespace list cannot be read, names for which rows could be read when narrowed with `namespace=` are remembered and shown under "Used before" in the suggestions. Up to 20 are remembered per target. For a connection with a pasted kubeconfig, they are remembered only until the tab is closed.

Pasting a reference copied with "Copy reference", a `kubectl` command, `pod/web-0 -n shop`, or `shop/web-0` into the search box does not make it a search condition; instead, it shows candidates to open. A pasted command is not run. The verbs that can be read are get, describe, edit, delete, scale, patch, logs, exec, attach, port-forward, rollout, set, top, label, annotate, cordon, uncordon, and drain. Text for which no destination can be determined, such as `docker.io/nginx`, is searched normally. If no tab matches the API server URL of the reference or `--context`, the app says so and asks you to choose from the connected tabs (it does not make a new connection). If there is `--server`, `-s`, `--cluster`, or `--kubeconfig`, it tells you to check the target. A command starting with `kubectl` is not searched, even when typed.

### Searching every open cluster

"Search all open clusters" in the "⋯" of a list or search results runs the current search just once in all connected tabs and shows the results per tab.

- For a search with no decided kind, it shows the number of list requests that will be sent, and nothing is sent until you press "Search".
- It is not re-read automatically.
- For a cluster that could not be searched (not connected, sign-in required, no permission, no such kind or namespace, and so on), it shows the reason instead of "No matches".
