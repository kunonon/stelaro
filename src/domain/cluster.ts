import type { ClientCertificate } from "@/domain/certificate"
import type { ServerVersion } from "@/domain/server-version"

// The kubeconfig source.
export type KubeconfigSource =
  // The default path (environment variable KUBECONFIG, else ~/.kube/config).
  | { kind: "default" }
  // path may be multiple files listed with the same separator as KUBECONFIG (launched from a
  // terminal).
  | { kind: "file"; path: string }
  // The pasted kubeconfig body. It contains credentials, so it is neither saved nor logged.
  | { kind: "text"; text: string }
  // KUBECONFIG or ~/.kube/config inside a WSL distribution.
  | { kind: "wsl"; distribution: string }

export type KubeconfigSourceKind = KubeconfigSource["kind"]

// One entry shown in the cluster picker. Corresponds to a kubeconfig context.
// cluster alone does not determine credentials, so the unit of a target is context.
export interface ClusterContext {
  name: string
  server: string | null
  // Whether it is the kubeconfig current-context.
  current: boolean
  // The command that may run on connect. kubeconfig can specify any command, so it is shown on
  // screen before connecting.
  // Values of secret-looking options are masked as ***.
  command: string | null
  // The match value that decides whether to connect automatically on next start. Rust makes it from
  // the source and all of the.
  // context, cluster and user entries with a per-machine key. The screen saves it and sends it back
  // on automatic connect (Rust compares). null without a key.
  // Rust always sends it. Omission is the same as null (so as not to add places that write
  // candidates by value).
  fingerprint?: string | null
  // The match value for manual connect. Like fingerprint, Rust makes it from the source and all of
  // the context, cluster and user entries, but.
  // the key is a random value only while the app is running, and is not saved. Sent back on Connect
  // and compared with the kubeconfig Rust re-reads.
  // Notices if, after the candidates were read, the command, API server, proxy-url, CA, TLS
  // settings or user entry were rewritten.
  // Rust always sends it. Omission is the same as null.
  definitionDigest?: string | null
  // The expiry of the client certificate written in kubeconfig. null for a user that does not use
  // one. Rust always sends it. Omission is the same as null.
  certificate?: ClientCertificate | null
  // Whether an AWS profile can be chosen when connecting. true only for the aws command with no
  // profile specified in kubeconfig.
  // Rust always sends it. Omission is the same as false.
  acceptsAwsProfile?: boolean
  // That another file listed in KUBECONFIG has a definition of this context, cluster or user with
  // different contents.
  // Rust always sends it. Omission is the same as empty.
  overlaps?: KubeconfigOverlap[]
}

// Same name with different contents. Only the definition of the earlier file (used) is used (same
// as kubectl).
export interface KubeconfigOverlap {
  kind: "context" | "cluster" | "user"
  name: string
  used: string
  ignored: string[]
}

// Candidate kubeconfigs directly under a folder. Kept per file, not merged.
export interface FolderContexts {
  files: { path: string; name: string; list: ContextList }[]
  // Files that could not be read, and files saying they are kubeconfig that could not be parsed.
  failed: { name: string; reason: string }[]
  // The number of files that are not kubeconfig.
  others: number
  // The number of files not examined because the count limit was exceeded.
  unchecked: number
  // The folder seal. Saved and checked by Rust when opened next. null without a key.
  seal: string | null
}

// The candidate targets read from kubeconfig. missing is where it looked when there was no file at
// the default path,
// held so as to guide differently from the case where a file exists with 0 contexts.
// skipped are paths listed in KUBECONFIG that were skipped because they did not exist.
// seal is the mark of the source file, checked by Rust before reading that file on next start.
// Attached only for files, when there is a key. Rust always sends it. Omission is the same as null.
export interface ContextList {
  contexts: ClusterContext[]
  missing: string | null
  skipped: string[]
  seal?: string | null
  // Rust created the match key on this start (match values saved by a previous start do not match).
  keyRenewed?: boolean
}

// An open connection. Credentials are held by the Rust side, and the screen holds only the ID.
export interface ClusterConnection {
  id: string
  context: string
  // The API server URL read from kubeconfig on connect (without credentials).
  // Used to tell apart tabs of same-named contexts by their headings.
  server: string
  // The namespace written in the kubeconfig context. Lists and searches right after connecting are
  // narrowed to this namespace.
  // null if not written (Rust always sends it. It may be omitted so that values are easy to build
  // where namespace does not matter).
  namespace?: string | null
  // The Kubernetes version of the API server. The value read on connect and on reconnect.
  // Rust always sends it. Omission is the same as "unknown" (so as not to add places that build
  // values).
  version?: ServerVersion
  // The expiry of the client certificate used to connect. null for a user that does not use one.
  // Rust always sends it. Omission is the same as null.
  certificate?: ClientCertificate | null
}

// Where a manifest without namespace is created. Same as Rust's apply: the context namespace, else
// default.
export function defaultNamespaceOf(connection: ClusterConnection): string {
  return connection.namespace || "default"
}

// The reason a connection's credentials cannot be used. rejected means the API server rejects them
// (401).
// signInRequired means the authentication command failed or does not finish, so requests are
// rejected without being sent until retried. reason is why.
export type CredentialProblem =
  | { connectionId: string; kind: "rejected" }
  | { connectionId: string; kind: "signInRequired"; reason: string }
