// The kubectl command corresponding to an Operation Log request. Returns only those that can be
// narrowed to one.
import type { Operation, RequestInfo } from "@/domain/operation"
import type { SavedSource } from "@/domain/tabs"

// The origin of a connection. The body of a pasted kubeconfig is not held.
export interface ConnectionOrigin {
  context: string
  source: SavedSource
  awsProfile: string | null
}

// Quoting rules. On Windows, written as something to paste into PowerShell.
export type Shell = "posix" | "powershell"

export interface KubectlCommand {
  command: string
  // What the command alone is not enough for. Empty if none.
  note: string
}

// Whether it consists only of characters that need no quotes. In PowerShell, @, commas and % can
// also have special meaning.
const PLAIN: Record<Shell, RegExp> = {
  posix: /^[\w@%+=:,./-]+$/,
  powershell: /^[\w+=:./-]+$/,
}

function quote(value: string, shell: Shell): string {
  if (PLAIN[shell].test(value)) return value
  return shell === "posix"
    ? `'${value.replace(/'/g, `'\\''`)}'`
    : `'${value.replace(/'/g, "''")}'`
}

// Whether it is multiple files joined by the KUBECONFIG separator. The list passed when launching
// from a terminal is all absolute paths.
const LISTED: Record<Shell, RegExp> = { posix: /:\//, powershell: /;/ }

// The connection flags and the sentence on what is missing.
function connectionOf(
  context: string,
  origin: ConnectionOrigin | null,
  shell: Shell,
): { args: string[]; note: string } {
  const args = ["--context", context]
  if (origin === null)
    return {
      args,
      note: "Add --kubeconfig if this context is not in your default kubeconfig.",
    }
  const { source, awsProfile } = origin
  const aws = awsProfile
    ? `Set AWS_PROFILE=${awsProfile}, which this connection uses.`
    : ""
  switch (source.kind) {
    case "default":
      return { args, note: aws }
    case "file":
      // --kubeconfig takes only one file.
      if (LISTED[shell].test(source.path))
        return {
          args,
          note: [
            `Set KUBECONFIG=${source.path}, which this connection uses.`,
            aws,
          ]
            .filter(Boolean)
            .join(" "),
        }
      return { args: ["--kubeconfig", source.path, ...args], note: aws }
    case "text":
      return {
        args,
        note: ["The kubeconfig was pasted, so add your own --kubeconfig.", aws]
          .filter(Boolean)
          .join(" "),
      }
    case "wsl":
      return {
        args: source.path ? ["--kubeconfig", source.path, ...args] : args,
        note: [`Run this in the WSL distribution ${source.distribution}.`, aws]
          .filter(Boolean)
          .join(" "),
      }
  }
}

// How the kind is specified. A kind with the same name may exist in another group, so for non-core
// ones the version and group are written too.
const kindOf = ({ resource, group, version }: RequestInfo) =>
  group ? `${resource}.${version}.${group}` : resource

// The kubectl arguments corresponding to the request, excluding connection flags. Null if they
// cannot be decided.
function argumentsOf(
  { purpose }: Operation,
  request: RequestInfo,
  query: URLSearchParams,
): string[] | null {
  const { verb, resource, group, namespace, name, subresource } = request
  const place = namespace === null ? [] : ["-n", namespace]
  const flag = (option: string, parameter: string) => {
    const value = query.get(parameter)
    return value ? [`${option}=${value}`] : []
  }
  const isPod = group === "" && resource === "pods"

  if (subresource === null && (verb === "list" || verb === "watch")) {
    // A watch on a single object has one matching command (kubectl get NAME --watch), but this app
    // does not send it.
    if (name !== null) return null
    const labels = query.get("labelSelector")
    return [
      "get",
      kindOf(request),
      ...(namespace === null ? ["-A"] : place),
      ...(labels ? ["-l", labels] : []),
      ...flag("--field-selector", "fieldSelector"),
      ...(verb === "watch" ? ["--watch"] : []),
    ]
  }
  if (name === null) return null
  if (subresource === null && verb === "get")
    return ["get", kindOf(request), name, ...place, "-o", "yaml"]
  if (!isPod) return null

  const container = query.get("container")
  const inContainer = container ? ["-c", container] : []
  if (subresource === "log" && verb === "get") {
    const on = (option: string, parameter: string) =>
      ["true", "1"].includes(query.get(parameter) ?? "") ? [option] : []
    const seconds = query.get("sinceSeconds")
    return [
      "logs",
      name,
      ...place,
      ...inContainer,
      ...on("--previous", "previous"),
      ...on("--follow", "follow"),
      ...on("--timestamps", "timestamps"),
      ...flag("--tail", "tailLines"),
      ...flag("--since-time", "sinceTime"),
      ...(seconds ? [`--since=${seconds}s`] : []),
      ...flag("--limit-bytes", "limitBytes"),
    ]
  }
  if (subresource === null && verb === "delete") {
    if (purpose !== "delete" && purpose !== "kill") return null
    return [
      "delete",
      "pod",
      name,
      ...place,
      ...(purpose === "kill" ? ["--grace-period=0", "--force"] : []),
    ]
  }
  const terminal = [
    ...(query.get("stdin") === "true" ? ["-i"] : []),
    ...(query.get("tty") === "true" ? ["-t"] : []),
  ]
  if (subresource === "exec" && purpose === "shell")
    return [
      "exec",
      ...terminal,
      name,
      ...place,
      ...inContainer,
      "--",
      ...query.getAll("command"),
    ]
  if (subresource === "attach" && purpose === "attach")
    return ["attach", ...terminal, name, ...place, ...inContainer]
  return null
}

export function kubectlCommand(
  operation: Operation,
  origin: ConnectionOrigin | null,
  shell: Shell,
): KubectlCommand | null {
  if (operation.request === null || operation.context === null) return null
  const [, query = ""] = operation.target.split("?")
  const args = argumentsOf(
    operation,
    operation.request,
    new URLSearchParams(query),
  )
  if (args === null) return null
  const connection = connectionOf(operation.context, origin, shell)
  return {
    command: ["kubectl", ...connection.args, ...args]
      .map((part) => quote(part, shell))
      .join(" "),
    note: connection.note,
  }
}
