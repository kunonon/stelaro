import { useCopyNotice } from "@/adapter/in/components/copy-notice"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import { Button } from "@/adapter/in/ui/button"
import { MoreIcon } from "@/adapter/in/ui/icons"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import type { OperationFilter } from "@/domain/operation"
import { plural } from "@/domain/plural"

const FILTER_LABELS: Record<OperationFilter, string> = {
  all: "All",
  changes: "Changes",
  failed: "Failed",
}
const FILTERS = Object.keys(FILTER_LABELS) as OperationFilter[]

// Actions of the Operation Log heading. In order: filter, cluster, ⋯.
export function OperationLogControls({
  filter,
  onFilterChange,
  cluster,
  clusters,
  onClusterChange,
  rowCount,
  markdown,
  onCopy,
  missing,
}: {
  filter: OperationFilter
  onFilterChange: (filter: OperationFilter) => void
  // Value of the selected cluster. Empty means all.
  cluster: string
  clusters: readonly { value: string; label: string; title: string }[]
  onClusterChange: (value: string) => void
  // Number of visible rows.
  rowCount: number
  // Turns the visible rows into text to copy. Built only when pressed.
  markdown: () => string
  onCopy: (text: string) => Promise<void>
  // Number of permissions rejected with 403 and not yet known to be granted. disabled is the reason
  // it cannot be opened.
  missing: { count: number; disabled: string | null; onOpen: () => void }
}) {
  const { notice, write } = useCopyNotice(onCopy)
  return (
    <>
      <NativeSelect
        size="sm"
        aria-label="Show operations"
        value={filter}
        onChange={(event) => {
          const next = FILTERS.find((at) => at === event.currentTarget.value)
          if (next) onFilterChange(next)
        }}
      >
        {FILTERS.map((at) => (
          <NativeSelectOption key={at} value={at}>
            {FILTER_LABELS[at]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <NativeSelect
        size="sm"
        aria-label="Cluster"
        className="max-w-56 min-w-0"
        title={clusters.find(({ value }) => value === cluster)?.title}
        value={cluster}
        onChange={(event) => onClusterChange(event.currentTarget.value)}
      >
        <NativeSelectOption value="">All clusters</NativeSelectOption>
        {clusters.map(({ value, label }) => (
          <NativeSelectOption key={value} value={value}>
            {label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <EntryMenu
        label="More operation log actions"
        icon={<MoreIcon />}
        variant="ghost"
        align="start"
        entries={[
          {
            id: "copy",
            label: "Copy as Markdown",
            disabled:
              rowCount === 0 ? "There are no operations to copy." : null,
            select: () =>
              write(markdown(), `Copied ${plural(rowCount, "row")}`),
          },
          {
            id: "missing",
            label: "Missing Permissions…",
            disabled:
              missing.count === 0
                ? "No refused requests (403) are in the log."
                : missing.disabled,
            select: missing.onOpen,
          },
        ]}
      />
      {missing.count > 0 && (
        <DisabledHint reason={missing.disabled}>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            disabled={missing.disabled !== null}
            focusableWhenDisabled
            onClick={missing.onOpen}
          >
            {plural(missing.count, "missing permission")}
          </Button>
        </DisabledHint>
      )}
      {/* Keep the element always present so that it can be announced. */}
      <span
        role="status"
        className={`min-w-0 truncate text-xs ${notice?.failed ? "text-destructive" : "text-muted-foreground"}`}
        title={notice?.text}
      >
        {notice?.text}
      </span>
    </>
  )
}
