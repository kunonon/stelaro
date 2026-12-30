import type {
  ClusterContext,
  ContextList,
  KubeconfigOverlap,
  KubeconfigSource,
} from "@/domain/cluster"
import { uniqueBy } from "@/domain/saved-cluster"

// One candidate of the cluster picker. In a folder, the same context name may exist in other files
// too, so it is paired with the source.
export interface ClusterChoice {
  id: string
  source: KubeconfigSource
  // The seal of the source file. After connecting, saved with the source restored on next start.
  seal: string | null
  context: ClusterContext
  // The file name used as the heading. null if not a folder.
  file: string | null
}

// The candidates of one source. If the same file has two contexts with the same name, only the
// first, which kube uses, is kept.
export function choicesOf(
  list: ContextList,
  source: KubeconfigSource,
  file: string | null = null,
): ClusterChoice[] {
  const place =
    source.kind === "file"
      ? source.path
      : source.kind === "wsl"
        ? source.distribution
        : null
  return uniqueBy(
    list.contexts.map((context) => ({
      id: JSON.stringify([source.kind, place, context.name]),
      source,
      seal: list.seal ?? null,
      context,
      file,
    })),
    (choice) => choice.id,
  )
}

// Whether any sentence contains all space-separated words, case-insensitively. true if there are no
// words.
export function hasWords(query: string, texts: readonly string[]): boolean {
  const all = texts.join("\n").toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => all.includes(word))
}

// The notice of same-named definitions with different contents among files listed in KUBECONFIG.
export function overlapText({
  kind,
  name,
  used,
  ignored,
}: KubeconfigOverlap): string {
  return `${kind.charAt(0).toUpperCase()}${kind.slice(1)} "${name}" is defined differently in ${ignored.length + 1} files. Using ${used}; ignored ${ignored.join(", ")}`
}

// The command with the chosen AWS profile. Same form as the text Rust keeps in the Operation Log.
export function awsCommand(profile: string, command: string): string {
  const quoted = /[\s'"]/.test(profile)
    ? `'${profile.replace(/'/g, "'\\''")}'`
    : profile
  return `AWS_PROFILE=${quoted} ${command}`
}
