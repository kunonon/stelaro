import { type ClusterChoice, hasWords } from "@/domain/cluster-choices"
import {
  type ConnectionTarget,
  type SavedSource,
  shortContextName,
} from "@/domain/tabs"

// One row of the list in the connection target field. The first line shows the short name, the
// second the text that tells them apart.
export interface ClusterOption {
  label: string
  detail: string
  // What is passed when chosen
  value:
    | { kind: "choice"; choice: ClusterChoice }
    | { kind: "recent"; target: ConnectionTarget }
}

export interface ClusterOptionGroup {
  label: string
  options: ClusterOption[]
}

function sourceText(source: SavedSource): string {
  switch (source.kind) {
    case "default":
      return "Default path"
    case "file":
      return source.path
    case "wsl":
      return `WSL ${source.distribution}`
    case "text":
      return "Pasted text"
  }
}

// If the short name on the first line equals the original name, it is not repeated on the second
// line
const detailOf = (context: string, ...rest: (string | null)[]) =>
  [context === shortContextName(context) ? null : context, ...rest]
    .filter(Boolean)
    .join(" · ")

// Only rows containing all the words typed in the field, arranged by heading. The most recently
// connected targets come first.
// So that the same heading does not appear twice, folder candidates arrive grouped by file.
export function clusterOptions(
  choices: readonly ClusterChoice[],
  recent: readonly ConnectionTarget[],
  query: string,
): ClusterOptionGroup[] {
  const groups = new Map<string, ClusterOptionGroup>()
  const add = (key: string, label: string, option: ClusterOption) => {
    const group = groups.get(key) ?? { label, options: [] }
    group.options.push(option)
    groups.set(key, group)
  }
  const matches = (context: string, detail: string, file: string | null) =>
    hasWords(query, [context, detail, file ?? ""])
  for (const target of recent) {
    // The URL is not saved, so they are told apart by load source
    const detail = detailOf(
      target.context,
      sourceText(target.source),
      target.awsProfile && `AWS profile ${target.awsProfile}`,
    )
    if (matches(target.context, detail, null))
      add("recent", "Recent", {
        label: shortContextName(target.context),
        detail,
        value: { kind: "recent", target },
      })
  }
  for (const choice of choices) {
    const { name, server } = choice.context
    const detail = detailOf(name, server)
    if (matches(name, detail, choice.file))
      add(`file/${choice.file ?? ""}`, choice.file ?? "Clusters", {
        label: shortContextName(name),
        detail,
        value: { kind: "choice", choice },
      })
  }
  return [...groups.values()]
}
