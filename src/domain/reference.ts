import type { ResourceKind, ResourceRef } from "@/domain/resource"
import {
  formatTerm,
  kindNamed,
  splitPrefix,
  writtenKind,
} from "@/domain/search-query"

// Writing out (formatReference) and reading (parseReference) text that points to a resource. Both
// handle the same format, so they are paired here and tested round-trip. Commands that are read are
// not executed.

export interface Reference {
  kind: ResourceKind
  // null for kinds without a namespace.
  namespace: string | null
  name: string
  // The API server URL (ClusterConnection.server, a form without credentials).
  server: string
  // null if unknown.
  uid: string | null
}

// A parsed reference. It does not hold the values of kubectl flags (such as --token).
export interface ParsedReference {
  // copied is the formatReference form, command is a kubectl command, and path is pod/web-0 or
  // shop/web-0.
  form: "copied" | "command" | "path"
  // The kind as written. For copied it is group and kind; otherwise the written word (in path it
  // may be a namespace).
  kind: { group: string; kind: string } | string
  namespace: string | null
  name: string
  server: string | null
  uid: string | null
  // The value of the command's --context, and the names of other flags that change the connection
  // target (such as --server; values are not held).
  context: string | null
  connection: string[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// A list row's key is the uid, or the namespace and name for rows without one. Use it only when it
// has the shape of a uid.
export const uidOfRowKey = (key: string): string | null =>
  UUID.test(key) ? key : null

// A form that stays one word, exactly as written, when pasted into a shell. RBAC names and the like
// can contain spaces and symbols.
const shellWord = (value: string) =>
  /^[A-Za-z0-9._:-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`

export function formatReference({
  kind,
  namespace,
  name,
  server,
  uid,
}: Reference): string {
  const apiVersion = kind.group ? `${kind.group}/${kind.version}` : kind.version
  // Core kinds are determined by the plural alone. Others get the version and group added so they
  // are not mistaken for a same-named kind of another group.
  const resource = kind.group
    ? `${kind.plural}.${kind.version}.${kind.group}`
    : kind.plural
  const written = shellWord(name)
  return [
    // This line can also be pasted into a shell, so names are quoted the same way.
    `${kind.kind} ${written}${namespace ? ` in ${namespace}` : ""}`,
    `server: ${server}`,
    `kind: ${apiVersion} ${kind.kind}`,
    ...(uid ? [`uid: ${uid}`] : []),
    `kubectl get ${resource} ${written}${namespace ? ` -n ${namespace}` : ""}`,
  ].join("\n")
}

// Delimit by heading words rather than lines, so it stays readable even if newlines turn into
// spaces or disappear on paste.
const COPIED =
  /^[\s\S]*?server:\s*(?<server>\S+?)\s*kind:\s*(?:(?<group>[a-z0-9.-]+)\/)?[a-z][a-z0-9-]*\s+(?<kind>[A-Za-z][A-Za-z0-9-]*?)\s*(?:uid:\s*(?<uid>[0-9a-fA-F-]{36})\s*)?kubectl get [a-z0-9.-]+ (?<name>'(?:[^']|'\\'')*'|[^\s']+)(?: -n (?<namespace>[a-z0-9-]+))?$/

function copied(text: string): ParsedReference | null {
  const found = COPIED.exec(text)?.groups
  if (!found) return null
  const { server, group = "", kind, uid, name, namespace } = found
  return {
    form: "copied",
    kind: { group, kind },
    namespace: namespace ?? null,
    name: name.startsWith("'")
      ? name.slice(1, -1).replace(/'\\''/g, "'")
      : name,
    server,
    uid: uid ?? null,
    context: null,
    connection: [],
  }
}

// Flags that take the next word as their value. Needed so a value is not misread as a name.
const VALUE_FLAGS = new Set(
  [
    "-n --namespace -o --output -l --selector -c --container -f --filename",
    "-k --kustomize -s --server -v -L --label-columns --context --cluster",
    "--kubeconfig --user --token --as --as-group --as-uid --username --password",
    "--certificate-authority --client-certificate --client-key",
    "--tls-server-name --cache-dir --request-timeout --field-selector --sort-by",
    "--tail --since --since-time --limit-bytes --grace-period --timeout",
    "--pod-running-timeout --max-log-requests --field-manager --subresource",
    "--template --profile --profile-output --chunk-size --replicas",
    "--current-replicas --resource-version --address --revision --to-revision",
    "--type --patch --patch-file --pod-selector",
  ].flatMap((line) => line.split(" ")),
)
// Flags that take no value (including those that take a value only with =).
const BOOLEAN_FLAGS = new Set(
  [
    "-A --all-namespaces -i --stdin -t --tty -q --quiet -w --watch --watch-only",
    "--follow -p --previous --timestamps --all-containers --prefix -R",
    "--recursive --show-labels --show-events --show-managed-fields --show-kind",
    "--no-headers --ignore-not-found --insecure-skip-tls-verify --ignore-errors",
    "--force --now --wait --all --output-watch-events --server-print",
    "--save-config --validate --cascade --dry-run --overwrite --list --local",
    "--containers --sum --no-sum --use-protocol-buffers --ignore-daemonsets",
    "--delete-emptydir-data --disable-eviction --all-pods",
  ].flatMap((line) => line.split(" ")),
)
// Flags that change the connection target. Their values are not held; only their presence is
// reported.
const CONNECTION_FLAGS = new Set([
  "-s",
  "--server",
  "--cluster",
  "--kubeconfig",
])

// How targets are written. Verbs not listed (apply, create and so on) are not read.
interface Verb {
  // The number of subcommand words after the verb (rollout restart, set image).
  words?: number
  // The kind when none is written.
  bare?: string
  // Words that may follow the target (container, port, labels to add). If absent, anything
  // following means it cannot be resolved to one.
  after?: RegExp
  // Flags that take no value with this verb, and flags that do.
  boolean?: string
  value?: string
}
const ASSIGNMENT = /=|-$/
const VERBS = new Map<string, Verb>([
  ["get", {}],
  ["describe", {}],
  ["edit", {}],
  ["delete", {}],
  ["scale", {}],
  ["patch", { value: "-p" }],
  ["logs", { bare: "pod", after: /./, boolean: "-f" }],
  ["exec", { bare: "pod", after: /./ }],
  ["attach", { bare: "pod" }],
  ["port-forward", { bare: "pod", after: /^[\w-]*:?[\w-]+$/ }],
  ["rollout", { words: 1 }],
  ["set", { words: 1, after: ASSIGNMENT }],
  ["top", {}],
  ["label", { after: ASSIGNMENT }],
  ["annotate", { after: ASSIGNMENT }],
  ["cordon", { bare: "node" }],
  ["uncordon", { bare: "node" }],
  ["drain", { bare: "node" }],
])
// From here on it is a command inside the container or a shell continuation.
const END_OF_COMMAND = new Set(["--", "|", "||", "&&", ";", ">", ">>", "#"])

// Splits a one-word flag into the flag and any attached value. Stacked forms such as -it, -fn shop
// and -nshop are also split here. Returns null if there is a flag for which it is unknown whether
// it takes a value.
function flagsOf(
  word: string,
  verb: Verb | undefined,
): { flag: string; value: string | null }[] | null {
  const takesValue = (flag: string) =>
    flag === verb?.value || (flag !== verb?.boolean && VALUE_FLAGS.has(flag))
  const equals = word.indexOf("=")
  if (word.startsWith("--")) {
    const flag = equals < 0 ? word : word.slice(0, equals)
    if (equals >= 0) return [{ flag, value: word.slice(equals + 1) }]
    if (takesValue(flag)) return [{ flag, value: null }]
    return BOOLEAN_FLAGS.has(flag) ? [] : null
  }
  for (let at = 1; at < word.length; at++) {
    const flag = `-${word[at]}`
    if (takesValue(flag))
      return [{ flag, value: word.slice(at + 1).replace(/^=/, "") || null }]
    if (word[at + 1] === "=") return []
    if (flag !== verb?.boolean && !BOOLEAN_FLAGS.has(flag)) return null
  }
  return []
}

function command(text: string): ParsedReference | null {
  const words = (text.match(/(?:'[^']*'|"[^"]*"|[^\s'"])+/g) ?? []).map(
    (word) => word.replace(/['"]/g, ""),
  )
  if (words[0] === "$") words.shift()
  if (words[0] !== "kubectl") return null
  let verb: Verb | undefined
  let namespace: string | null = null
  let context: string | null = null
  const connection: string[] = []
  const rest: string[] = []
  for (let at = 1; at < words.length; at++) {
    const word = words[at]
    if (END_OF_COMMAND.has(word)) break
    if (!word.startsWith("-")) {
      if (verb) rest.push(word)
      else {
        verb = VERBS.get(word)
        if (!verb) return null
      }
      continue
    }
    const flags = flagsOf(word, verb)
    if (!flags) return null
    for (const { flag, value: joined } of flags) {
      const value = joined ?? words[++at] ?? ""
      if (flag === "-n" || flag === "--namespace") namespace = value || null
      else if (flag === "--context") context = value || null
      else if (CONNECTION_FLAGS.has(flag) && !connection.includes(flag))
        connection.push(flag)
    }
  }
  if (!verb) return null
  const [first = "", ...others] = rest.slice(verb.words ?? 0)
  const slashed = first.split("/")
  let kind: string
  let name: string
  if (slashed.length === 2) [kind, name] = slashed
  else if (verb.bare) [kind, name] = [verb.bare, first]
  else [kind, name] = [first, others.shift() ?? ""]
  if (!kind || !name || kind === "all" || /[=,/]/.test(kind + name)) return null
  // Two or more targets cannot be resolved to one.
  if (!others.every((word) => verb?.after?.test(word))) return null
  return {
    form: "command",
    kind,
    namespace,
    name,
    server: null,
    uid: null,
    context,
    connection,
  }
}

// pod/web-0, shop/web-0. Names are limited to the lower-case form the API server accepts, and ":"
// is accepted only for RBAC kinds.
const PATH =
  /^(?<left>[A-Za-z0-9.-]+)\/(?<name>[a-z0-9](?:[a-z0-9.:-]*[a-z0-9])?)(?:\s+(?:-n\s+|--namespace(?:=|\s+))(?<namespace>[a-z0-9-]+))?$/

function path(text: string): ParsedReference | null {
  const found = PATH.exec(text)?.groups
  if (!found) return null
  const { left, name, namespace } = found
  if (name.includes(":") && !/role/i.test(left)) return null
  return {
    form: "path",
    kind: left,
    namespace: namespace ?? null,
    name,
    server: null,
    uid: null,
    context: null,
    connection: [],
  }
}

export function parseReference(written: string): ParsedReference | null {
  const text = written.trim()
  return copied(text) ?? command(text) ?? path(text)
}

// The part of the search box text that is read as a reference. Leading kind= and namespace= terms
// (the ones present by default) are excluded.
export const referenceIn = (text: string): ParsedReference | null =>
  parseReference(splitPrefix(text).rest)

// Whether the text should stay in the search box instead of becoming a search condition. kubectl
// commands and written-out references are not searched even when typed (so tokens are not
// remembered and command words do not trigger reading all kinds). Forms like shop/web-0 are held
// only when pasted, because people type things such as image names to search. Forms whose target
// cannot be determined even when pasted (docker.io/nginx, label keys, CIDRs) are searched as plain
// text.
export function holdsSearch(
  text: string,
  pasted: boolean,
  kinds: readonly ResourceKind[],
): boolean {
  const { rest } = splitPrefix(text)
  if (/^(\$\s*)?kubectl\s+\S/.test(rest)) return true
  const found = parseReference(rest)
  return (
    found !== null &&
    (found.form !== "path" ||
      (pasted && resolveReference(found, kinds) !== null))
  )
}

// What a reference points to. open can be opened in the detail pane. search is searched for because
// the kind or namespace is not fixed.
export type ResolvedReference =
  | { type: "open"; ref: ResourceRef }
  | {
      type: "search"
      // The text to put in the search box.
      text: string
      // The namespace text names (read without confirming it exists).
      namespaces: string[]
      // The kind and namespace to search. Used for candidate names.
      kind: ResourceKind | null
      name: string
    }

// kubectl ways of writing a kind (po, pods, deploy, deployments.v1.apps, deployment.apps).
function writtenAs(
  kinds: readonly ResourceKind[],
  word: string,
): ResourceKind | null {
  const named = kindNamed(kinds, word)
  if (named) return named
  const [head, ...rest] = word.toLowerCase().split(".")
  const group = rest.join(".")
  return (
    kinds.find(
      (kind) =>
        (kind.plural === head || kind.kind.toLowerCase() === head) &&
        (group === kind.group || group === `${kind.version}.${kind.group}`),
    ) ?? null
  )
}

// namespaces is the range searched when the reference has no namespace (the namespace= terms of the
// search box). Returns null for a path form whose left side can be neither a kind nor a namespace.
export function resolveReference(
  { form, kind: written, namespace, name }: ParsedReference,
  kinds: readonly ResourceKind[],
  namespaces: readonly string[] = [],
): ResolvedReference | null {
  let kind: ResourceKind | null
  let within = namespace
  if (typeof written !== "string")
    kind =
      kinds.find(
        (one) => one.group === written.group && one.kind === written.kind,
      ) ?? null
  else {
    kind = writtenAs(kinds, written)
    if (!kind && form === "path") {
      if (within !== null || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(written))
        return null
      within = written
    }
  }
  // A reference without a namespace is taken to be in the search namespace if there is only one
  // (like omitting -n in kubectl).
  if (within === null && namespaces.length === 1) within = namespaces[0]
  if (kind && (!kind.namespaced || within))
    return {
      type: "open",
      ref: { kind, namespace: kind.namespaced ? within : null, name },
    }
  const scope = within ? [within] : [...namespaces]
  const terms = [
    ...(kind ? [formatTerm("kind", writtenKind(kinds, kind))] : []),
    ...(scope.length === 1
      ? [formatTerm("namespace", scope[0])]
      : scope.length > 1
        ? [`(${scope.map((one) => formatTerm("namespace", one)).join(" OR ")})`]
        : []),
    formatTerm("name", name),
  ]
  return {
    type: "search",
    text: `${terms.join(" ")} `,
    namespaces: scope,
    kind,
    name,
  }
}
