import { useEffect, useRef, useState } from "react"
import { EntryMenu } from "@/adapter/in/components/EntryMenu"
import type { MenuEntry } from "@/adapter/in/components/menu-entry"
import { Button } from "@/adapter/in/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/adapter/in/ui/context-menu"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { MoreIcon, RefreshIcon } from "@/adapter/in/ui/icons"
import { useOverflow } from "@/adapter/in/ui/overflow"
import { Tooltip } from "@/adapter/in/ui/tooltip"
import {
  movePin,
  pinKey,
  pinnedOf,
  togglePin,
  uncheckedPins,
} from "@/domain/pinned-kinds"
import {
  ARGO_CD_GROUP_VERSION,
  type CategoryId,
  type KindFailure,
  type KindGroup,
  kindKey,
  type ResourceCategory,
  type ResourceKind,
} from "@/domain/resource"

// Category headings. Made a Record so that type checking catches a missed entry when a category is
// added to domain.
const CATEGORY_LABELS: Record<CategoryId, string> = {
  workloads: "Workloads",
  network: "Network",
  config: "Config",
  storage: "Storage",
  cluster: "Cluster",
  "argo-cd": "Argo CD",
}

interface ResourceKindListProps {
  categories: ResourceCategory[]
  // Kinds found in the cluster that do not fit the fixed categories (ServiceAccount and CRDs).
  // Shown after the categories, per API group.
  groups?: KindGroup[]
  // Kind whose list is shown. null while searching all kinds.
  selected: ResourceKind | null
  onSelect: (kind: ResourceKind) => void
  // Reason when the cluster's kinds (including Argo CD) could not be checked, and the action to
  // check again. Shown at the end of the list. error is why the whole could not be read (null if
  // the whole was read), and failed is the groups whose kinds could not be read, with reasons.
  // Kinds of those groups are missing from the list, so show which groups are missing.
  discovery?: {
    error: string | null
    failed: KindFailure[]
    onRetry: () => void
    // Button that follows up on the reason for a group (group/version) that could not be read.
    about: (
      groupVersion: string,
      reason: string,
    ) => { label: string; onSelect: () => void }
  }
  // Kinds pinned at the top (pinKey). Added and removed in the right-click menu. If not passed,
  // pins are not shown.
  pinned?: readonly string[]
  onPinnedChange?: (pinned: string[]) => void
  // Collapsed headings (category IDs, group:<group>, pinned).
  collapsed?: readonly string[]
  onCollapsedChange?: (collapsed: string[]) => void
  // Re-reads the cluster's kinds. reloading is whether reading is in progress.
  onReload?: () => void
  reloading?: boolean
}

// CRDs have long names, so truncate if they do not fit the width and show the whole in title. Not
// added when it fits (a description with the same name would overlap the right-click menu).
function KindButton({
  kind,
  current,
  onClick,
}: {
  kind: ResourceKind
  current: boolean
  onClick: () => void
}) {
  const [label, setLabel] = useState<HTMLSpanElement | null>(null)
  const { right: cut } = useOverflow(label)
  return (
    <Button
      variant={current ? "secondary" : "ghost"}
      size="sm"
      className="min-w-0 flex-1 justify-start"
      aria-current={current ? "page" : undefined}
      data-kind={pinKey(kind)}
      onClick={onClick}
      title={cut ? kind.label : undefined}
    >
      <span ref={setLabel} className="min-w-0 truncate">
        {kind.label}
      </span>
    </Button>
  )
}

// Left pane. Lists resource kinds by category.
export function ResourceKindList({
  categories,
  groups = [],
  selected,
  onSelect,
  discovery,
  pinned = [],
  onPinnedChange,
  collapsed = [],
  onCollapsedChange,
  onReload,
  reloading = false,
}: ResourceKindListProps) {
  const nav = useRef<HTMLElement>(null)
  const reload = useRef<HTMLButtonElement>(null)
  // Kind whose pin was changed. The item moves or disappears, so move focus to that kind's button
  // after the change.
  const moved = useRef<string | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: move only once when the pin order changes
  useEffect(() => {
    const key = moved.current
    if (key === null) return
    moved.current = null
    const button = [
      ...(nav.current?.querySelectorAll<HTMLElement>("[data-kind]") ?? []),
    ].find((element) => element.dataset.kind === key)
    // If the original category is collapsed, there is no button for the unpinned kind.
    const target = button ?? reload.current
    target?.focus()
  }, [pinned])

  const all = [...categories, ...groups].flatMap(({ kinds }) => kinds)
  const pinnedKinds = pinnedOf(pinned, all)
  const shownKeys = pinnedKinds.map(pinKey)

  // Pin menu of that kind. inPinned is whether the item is under the Pinned heading (reordering is
  // offered only there).
  const pinEntries = (kind: ResourceKind, inPinned: boolean): MenuEntry[] => {
    if (!onPinnedChange) return []
    const key = pinKey(kind)
    const change = (next: string[]) => {
      moved.current = key
      onPinnedChange(next)
    }
    const at = shownKeys.indexOf(key)
    const move = (by: -1 | 1) => () =>
      change(movePin(pinned, shownKeys, key, by))
    return [
      {
        id: "pin",
        label: pinned.includes(key) ? "Unpin" : "Pin",
        select: () => change(togglePin(pinned, key)),
      },
      ...(inPinned
        ? [
            {
              id: "up",
              label: "Move up",
              disabled: at === 0 ? "Already first." : null,
              select: move(-1),
            },
            {
              id: "down",
              label: "Move down",
              disabled: at === shownKeys.length - 1 ? "Already last." : null,
              select: move(1),
            },
          ]
        : []),
    ]
  }

  const item = (kind: ResourceKind, inPinned: boolean) => {
    const current = selected !== null && kindKey(kind) === kindKey(selected)
    const button = (
      <KindButton
        kind={kind}
        current={current}
        onClick={() => onSelect(kind)}
      />
    )
    if (!onPinnedChange) {
      return (
        <div key={kindKey(kind)} className="flex">
          {button}
        </div>
      )
    }
    const entries = pinEntries(kind, inPinned)
    return (
      <ContextMenu key={kindKey(kind)}>
        <ContextMenuTrigger className="flex items-center">
          {button}
          {inPinned && (
            <EntryMenu
              label={`${kind.label} pin actions`}
              icon={<MoreIcon />}
              variant="ghost"
              entries={entries}
            />
          )}
        </ContextMenuTrigger>
        <ContextMenuContent>
          {entries.map(({ id, label, disabled, select }) => (
            <ContextMenuItem
              key={id}
              disabled={Boolean(disabled)}
              className="data-disabled:text-muted-foreground data-disabled:opacity-100"
              onSelect={select}
            >
              <span className="min-w-0 wrap-anywhere">
                {label}
                {disabled && <span className="block text-xs">{disabled}</span>}
              </span>
            </ContextMenuItem>
          ))}
        </ContextMenuContent>
      </ContextMenu>
    )
  }

  // One category with kinds listed under a heading. Fixed categories and API groups are rendered in
  // the same shape. Pressing the heading collapses it.
  const section = (id: string, heading: string, kinds: ResourceKind[]) => {
    const open = !collapsed.includes(id)
    return (
      <section key={id} className="flex flex-col">
        <Disclosure
          open={open}
          onOpenChange={(next) =>
            onCollapsedChange?.(
              next
                ? collapsed.filter((other) => other !== id)
                : [...collapsed, id],
            )
          }
          className="ml-1 py-1 text-xs font-medium break-words text-muted-foreground"
        >
          {heading}
        </Disclosure>
        {open && kinds.map((kind) => item(kind, id === "pinned"))}
      </section>
    )
  }
  // Argo CD is one of the categories in the left list, so when its group could not be read, show it
  // by the name Argo CD. Other groups are listed with the group name and reason.
  const argoCd = discovery?.failed.find(
    ({ groupVersion }) => groupVersion === ARGO_CD_GROUP_VERSION,
  )
  const others =
    discovery?.failed.filter(
      ({ groupVersion }) => groupVersion !== ARGO_CD_GROUP_VERSION,
    ) ?? []
  const unchecked = discovery
    ? uncheckedPins(pinned, all, discovery.failed, discovery.error !== null)
    : []
  // Button to examine the APIService serving that group or, if rejected, to view your own identity.
  const why = (groupVersion: string, reason: string) => {
    const about = discovery?.about(groupVersion, reason)
    return (
      about && (
        <Button
          variant="outline"
          size="xs"
          aria-label={`${about.label} ${groupVersion}`}
          className="text-foreground"
          onClick={about.onSelect}
        >
          {about.label}
        </Button>
      )
    )
  }
  return (
    <nav
      ref={nav}
      aria-label="Resource kinds"
      className="flex flex-col gap-3 p-2"
    >
      {onReload && (
        <div className="-mb-2 flex items-center justify-between pl-2">
          <h2 className="text-xs font-semibold">Kinds</h2>
          <Tooltip content="Read the kinds of the cluster again">
            <Button
              ref={reload}
              size="icon-xs"
              variant="ghost"
              aria-label="Reload kinds"
              disabled={reloading}
              focusableWhenDisabled
              onClick={onReload}
            >
              <RefreshIcon
                className={
                  reloading
                    ? "motion-safe:animate-spin motion-reduce:animate-pulse"
                    : undefined
                }
              />
            </Button>
          </Tooltip>
          {/* Render it even while empty so that announcement can begin. */}
          <span role="status" className="sr-only">
            {reloading ? "Reading kinds…" : ""}
          </span>
        </div>
      )}
      {pinnedKinds.length > 0 && section("pinned", "Pinned", pinnedKinds)}
      {categories.map((category) =>
        section(category.id, CATEGORY_LABELS[category.id], category.kinds),
      )}
      {/* The heading is the group name. The core group has no name, so show Core. */}
      {groups.map(({ group, kinds }) =>
        section(`group:${group}`, group || "Core", kinds),
      )}
      {discovery && (
        <div
          role="alert"
          className="flex flex-col items-start gap-2 px-2 text-xs"
        >
          {discovery.error !== null && (
            <p className="break-words text-destructive">
              Could not check for Argo CD and other kinds: {discovery.error}
            </p>
          )}
          {argoCd && (
            <p className="break-words text-destructive">
              Could not check for Argo CD: {argoCd.reason}{" "}
              {why(argoCd.groupVersion, argoCd.reason)}
            </p>
          )}
          {others.length > 0 && (
            <div className="flex flex-col gap-1 text-destructive">
              <p>These API groups could not be read:</p>
              {others.map(({ groupVersion, reason }) => (
                <p key={groupVersion} className="wrap-anywhere">
                  {`${groupVersion} (${reason})`} {why(groupVersion, reason)}
                </p>
              ))}
            </div>
          )}
          {unchecked.length > 0 && (
            <p className="break-words text-destructive">
              {`Pinned kinds that could not be checked: ${unchecked.join(", ")}.`}
            </p>
          )}
          <Button variant="outline" size="sm" onClick={discovery.onRetry}>
            Retry
          </Button>
        </div>
      )}
    </nav>
  )
}
