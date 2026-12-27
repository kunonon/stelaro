import {
  CENTER_SCREENS,
  type CenterScreen,
} from "@/adapter/in/components/center-screens"
import {
  DETAIL_TABS,
  detailTabsOf,
  rowTabsOf,
} from "@/adapter/in/components/detail-tabs"
import {
  type OpenTarget,
  referenceLead,
} from "@/adapter/in/components/reference-lead"
import type { Place } from "@/adapter/in/hooks/place"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import { type ParsedReference, parseReference } from "@/domain/reference"
import {
  isSameKind,
  POD_KIND,
  type ResourceKind,
  type ResourceTable,
} from "@/domain/resource"
import { formatTerm, kindNamed, writtenKind } from "@/domain/search-query"

// How the typed words are read. Resources are not read until kind is determined.
export interface GoToWords {
  // The fully typed kind (followed by a space or another word)
  kind: ResourceKind | null
  tab: DetailTab | null
  // Words other than kind and tab. Finds those whose name or namespace contains all of them.
  rest: string[]
}

// What happens when chosen. No mutating operations are included.
export type GoToAction =
  | { type: "place"; place: Place }
  | { type: "tab"; tabId: string }
  | { type: "reference"; tabId: string; reference: ParsedReference }

export interface GoToOption {
  id: string
  label: string
  detail?: string
  action: GoToAction
}
export interface GoToGroup {
  label: string
  options: GoToOption[]
  more?: number
}

const ROW_LIMIT = 8
const KIND_LIMIT = 6

// Tabs known to open for the kind before the object is read
const tabsOf = (kind: ResourceKind): DetailTab[] => [
  ...detailTabsOf(kind, null),
  ...rowTabsOf(kind),
  ...(isSameKind(kind, POD_KIND) ? (["files"] as const) : []),
]

export function readWords(
  text: string,
  kinds: readonly ResourceKind[],
): GoToWords {
  const words = text.trim().split(/\s+/).filter(Boolean)
  const finished = /\s$/.test(text) ? words : words.slice(0, -1)
  const at = finished.findIndex((word) => kindNamed(kinds, word) !== null)
  if (at < 0) return { kind: null, tab: null, rest: words }
  const kind = kindNamed(kinds, words[at]) as ResourceKind
  const rest = words.filter((_, index) => index !== at)
  // A tab name is read only from the last word. Words in the middle may be a name or namespace.
  const last = rest[rest.length - 1]?.toLowerCase()
  const tab = DETAIL_TABS.find(
    ({ value, label }) =>
      (value === last || label.toLowerCase() === last) &&
      tabsOf(kind).includes(value),
  )
  return {
    kind,
    tab: tab?.value ?? null,
    // A namespace/name copied from the detail pane is also read as two words, namespace and name
    rest: (tab ? rest.slice(0, -1) : rest).flatMap((word) =>
      word.split("/").filter(Boolean),
    ),
  }
}

const holds = (text: string, words: readonly string[]) => {
  const folded = text.toLowerCase()
  return words.every((word) => folded.includes(word.toLowerCase()))
}

// Order: names equal to the word, names starting with it, then the rest
function rank(name: string, words: readonly string[]): number {
  const lower = words.map((word) => word.toLowerCase())
  if (lower.includes(name)) return 0
  return lower.some((word) => name.startsWith(word)) ? 1 : 2
}

function rowOptions(
  { kind, tab, rest }: GoToWords & { kind: ResourceKind },
  table: ResourceTable,
): GoToGroup[] {
  const found = table.rows
    .filter(({ name, namespace }) =>
      rest.every(
        (word) => holds(name, [word]) || holds(namespace ?? "", [word]),
      ),
    )
    .map((row) => ({ row, rank: rank(row.name, rest) }))
    .sort((a, b) => a.rank - b.rank)
  if (found.length === 0) return []
  const tabLabel = DETAIL_TABS.find(({ value }) => value === tab)?.label
  return [
    {
      label: kind.label,
      options: found.slice(0, ROW_LIMIT).map(({ row }) => ({
        id: `row:${row.key}`,
        label: `${kind.kind} ${row.name}`,
        detail: [
          ...(row.namespace === null ? [] : [`in ${row.namespace}`]),
          ...(tabLabel ? [`opens ${tabLabel}`] : []),
        ].join(", "),
        action: {
          type: "place",
          place: {
            view: null,
            search: null,
            kind: null,
            detail: {
              target: { kind, namespace: row.namespace, name: row.name },
              tab: tab ?? undefined,
            },
          },
        },
      })),
      more: Math.max(0, found.length - ROW_LIMIT),
    },
  ]
}

const listOption = (
  kinds: readonly ResourceKind[],
  kind: ResourceKind,
  rest: readonly string[],
): GoToOption => ({
  id: `list:${kind.group}/${kind.kind}`,
  label:
    rest.length === 0
      ? `${kind.label} list`
      : `${kind.label} list, searched for ${rest.join(" ")}`,
  detail: kind.group || undefined,
  action: {
    type: "place",
    place: {
      view: "list",
      search: `${[formatTerm("kind", writtenKind(kinds, kind)), ...rest].join(" ")} `,
      kind,
      detail: null,
    },
  },
})

// Builds candidate destinations from the typed text. table is the list of the determined kind, null
// until read.
export function goToGroups({
  text,
  kinds,
  table,
  tabId,
  targets,
}: {
  text: string
  // The kinds of the selected tab's cluster. Empty if not connected.
  kinds: readonly ResourceKind[]
  table: ResourceTable | null
  // The selected tab
  tabId: string
  targets: readonly OpenTarget[]
}): { groups: GoToGroup[]; note: string | null } {
  const typed = text.trim()
  // On an unconnected tab the kinds are unknown, so it is not read
  const reference = kinds.length > 0 ? parseReference(text) : null
  const opening =
    reference &&
    referenceLead({
      reference,
      kinds,
      namespaces: [],
      tabId,
      targets,
      after: "",
    })
  if (opening)
    return {
      groups: [
        {
          label: "Open",
          options: opening.group.items.flatMap(({ label, command }) =>
            command?.type === "open"
              ? [
                  {
                    id: `reference:${command.tabId}`,
                    label: String(label),
                    action: { ...command, type: "reference" as const },
                  },
                ]
              : [],
          ),
        },
      ],
      note: opening.note,
    }
  const words = readWords(text, kinds)
  const { kind, rest } = words
  const clusters: GoToGroup = {
    label: "Open clusters",
    options: targets
      .filter(
        (target) =>
          target.tabId !== tabId && holds(target.title, typed.split(/\s+/)),
      )
      .map((target) => ({
        id: `tab:${target.tabId}`,
        label: target.title,
        detail: target.server,
        action: { type: "tab", tabId: target.tabId },
      })),
  }
  if (kind) {
    const rows = table ? rowOptions({ ...words, kind }, table) : []
    const list = { label: "List", options: [listOption(kinds, kind, rest)] }
    // Until a name is typed no row is selected, so the list goes first
    const groups = rest.length === 0 ? [list, ...rows] : [...rows, list]
    return {
      groups: [...groups, clusters].filter(({ options }) => options.length > 0),
      note: table && rows.length === 0 ? `No ${kind.label} match.` : null,
    }
  }
  // A kind name is being typed. Only the first word is considered.
  const starts = (name: string) =>
    typed !== "" && name.toLowerCase().startsWith(typed.toLowerCase())
  const exact = typed === "" ? null : kindNamed(kinds, typed)
  const named = kinds.filter(
    (one) =>
      one !== exact &&
      [one.label, one.kind, one.plural, ...(one.shortNames ?? [])].some(starts),
  )
  const matching = exact ? [exact, ...named] : named
  const screens = (Object.keys(CENTER_SCREENS) as CenterScreen[]).filter(
    (screen) =>
      kinds.length > 0 &&
      typed !== "" &&
      holds(CENTER_SCREENS[screen].label, typed.split(/\s+/)),
  )
  return {
    groups: [
      {
        label: "List",
        options: matching
          .slice(0, KIND_LIMIT)
          .map((one) => listOption(kinds, one, [])),
        more: Math.max(0, matching.length - KIND_LIMIT),
      },
      {
        label: "Screens",
        options: screens.map((screen) => ({
          id: `screen:${screen}`,
          label: CENTER_SCREENS[screen].label,
          action: {
            type: "place" as const,
            place: { view: screen, search: null, kind: null, detail: null },
          },
        })),
      },
      clusters,
    ].filter(({ options }) => options.length > 0),
    note:
      kinds.length === 0
        ? "This tab is not connected. Only open clusters are listed."
        : typed !== "" && matching.length === 0
          ? "Start with a kind, such as po or deploy, to find a resource."
          : null,
  }
}
