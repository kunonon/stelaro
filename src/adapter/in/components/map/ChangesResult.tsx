import { useMemo, useState } from "react"
import { LimitedList } from "@/adapter/in/components/map/LimitedList"
import { PanelButton } from "@/adapter/in/components/map/PanelButton"
import { ResultRow } from "@/adapter/in/components/map/ResultRow"
import {
  buildClusterMap,
  type ClusterMapData,
  type ClusterMapModel,
} from "@/domain/cluster-map"
import {
  type ChangeGroup,
  type MapChange,
  mapChanges,
} from "@/domain/map-changes"
import type { MapTarget } from "@/domain/map-locate"

const TITLES: Record<ChangeGroup, string> = {
  problems: "New problems",
  recovered: "Recovered",
  idle: "Now idle, suspended or scaled to 0",
  services: "Services that no longer select Pods",
  policies: "Changed NetworkPolicies",
  added: "Added",
  removed: "Removed",
  standing: "Problems since before the baseline",
}
const ORDER: ChangeGroup[] = [
  "problems",
  "recovered",
  "idle",
  "services",
  "policies",
  "added",
  "removed",
  "standing",
]
// Number listed at once
const MAX_LISTED = 40

const scopeName = (scope: string | null | undefined) =>
  scope ? `namespace ${scope}` : "all namespaces"

// Changes since the baseline, shown in the map's right panel. Pressing a row shows its target on
// the map.
export function ChangesResult({
  baseline,
  since,
  data,
  model,
  onShow,
}: {
  baseline: ClusterMapData
  // The text of the baseline time
  since: string
  data: ClusterMapData
  model: ClusterMapModel
  onShow: (target: MapTarget) => void
}) {
  const sameScope = (baseline.scope ?? null) === (data.scope ?? null)
  const missing = baseline.missing || data.missing
  const old = useMemo(() => buildClusterMap(baseline), [baseline])
  const found = useMemo(
    () =>
      sameScope && !missing
        ? mapChanges({ data: baseline, model: old }, { data, model })
        : null,
    [baseline, old, data, model, sameScope, missing],
  )
  if (!found)
    return (
      <p className="px-3 py-2 text-sm">
        {sameScope
          ? `Can't compare: namespace ${data.scope} was missing at ${baseline.missing ? "the baseline" : "the last read"}.`
          : `Can't compare: the baseline from ${since} covers ${scopeName(baseline.scope)}, and the map now shows ${scopeName(data.scope)}.`}
      </p>
    )
  const { groups, skipped } = found
  const news = ORDER.filter(
    (group) => group !== "standing" && groups[group].length > 0,
  )
  return (
    <div className="flex flex-col text-sm">
      <div className="flex flex-col gap-1 px-3 py-2 text-xs">
        <p className="text-muted-foreground">Compared with {since}</p>
        {skipped.length > 0 && (
          <p>
            Not compared, because not all of them could be read both times:{" "}
            {skipped.join(", ")}.
          </p>
        )}
      </div>
      {news.length === 0 && (
        <p className="border-t px-3 py-2">
          {skipped.length > 0
            ? "No changes in what was compared"
            : "No changes since then"}
        </p>
      )}
      {ORDER.map(
        (group) =>
          groups[group].length > 0 && (
            <Group
              key={group}
              title={TITLES[group]}
              changes={groups[group]}
              collapsed={group === "standing"}
              onShow={onShow}
            />
          ),
      )}
    </div>
  )
}

function Group({
  title,
  changes,
  collapsed,
  onShow,
}: {
  title: string
  changes: MapChange[]
  // Whether it starts collapsed
  collapsed: boolean
  onShow: (target: MapTarget) => void
}) {
  const [open, setOpen] = useState(!collapsed)
  return (
    <section className="flex flex-col gap-1 border-t px-3 py-2">
      <div className="flex items-center gap-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          {title} ({changes.length})
        </h4>
        {collapsed && (
          <PanelButton
            variant="ghost"
            size="xs"
            className="ml-auto h-5 px-1.5 text-muted-foreground"
            aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} ${title.toLowerCase()}`}
            onClick={() => setOpen(!open)}
          >
            {open ? "Hide" : "Show"}
          </PanelButton>
        )}
      </div>
      {open && (
        <LimitedList
          items={changes}
          limit={MAX_LISTED}
          className="flex flex-col gap-1.5"
          noun="change"
          of={title}
          render={({ key, target, before, after, ...change }) => (
            <ResultRow
              key={key}
              {...change}
              onShow={target ? () => onShow(target) : undefined}
            >
              <p className="text-muted-foreground">Before: {before}</p>
              <p>Now: {after}</p>
            </ResultRow>
          )}
        />
      )}
    </section>
  )
}
