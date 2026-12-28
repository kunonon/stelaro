import { useMemo, useRef, useState } from "react"
import type { ScrollPlace } from "@/adapter/in/hooks/scroll-place"
import { useClosingValue } from "@/adapter/in/hooks/useClosingValue"
import type { DetailTab } from "@/adapter/in/hooks/useDetailSections"
import {
  isSameKind,
  type ResourceKind,
  type ResourceRef,
  refKey,
} from "@/domain/resource"

// The list to step through and the current resource's position in it
export interface Siblings {
  refs: readonly ResourceRef[]
  at: number
  // Which list it was opened from. Without it, not aligned to the list after opening.
  from?: "list" | "search"
  // The current resource is no longer in the list (gone or filtered out). It is put in refs at its
  // original position.
  missing?: true
}

export interface DetailEntry {
  target: ResourceRef
  // The uid the source holds, when followed from an owner reference or an event list. If it differs
  // from the opened target's uid, it may be something else.
  // listed means from an event list. from is the referencing resource ("Pod/web-1") or the list's
  // name.
  // pasted means the uid is that of a pasted reference. In either case, tells whether it is the
  // same thing.
  expected?: { uid: string; from: string; listed?: boolean; pasted?: boolean }
  // The shown tab. Overview if absent.
  tab?: DetailTab
  // The work screen to open initially (name of a value in useDetailWorks). Not opened on return.
  work?: string
  // The list at the time of opening from a list or search results. Used to step to neighboring
  // resources.
  siblings?: Siblings
  // Where the user was reading on leaving, shown on return. Absent if at the top.
  place?: ScrollPlace | null
  // Where to move focus right after stepping
  focus?: "previous" | "next" | "title"
  // Forbidden text to examine right on open. When opened from a bottom panel log.
  forbidden?: { text: string }
  // Whether returned from history. If it no longer exists, notify and close.
  returned?: true
}

export interface ShownDetail {
  entry: DetailEntry
  // A number identifying the content. While the same number and resource, the content is not
  // rebuilt (keeps the body being edited and terminals).
  // Every open gets a new number, even if the followed destination is the same resource. Going back
  // in history restores the previous number.
  pane: number
  // Whether it came by moving within the detail pane or from history. Distinguished from opening
  // from a list and so on.
  moved: boolean
  // The list that grew or shrank after opening. Absent if unchanged. Rebuilding entry would repeat
  // once-on-open actions.
  relisted?: Siblings
}

// The list being shown
export const siblingsOf = ({ entry, relisted }: ShownDetail) =>
  relisted ?? entry.siblings

export const isSameResource = (a: ResourceRef, b: ResourceRef) =>
  isSameKind(a.kind, b.kind) && a.namespace === b.namespace && a.name === b.name

// Aligns the previous list to the current one. If target disappeared, inserts it right after what
// was before it, so stepping still works.
function relist(
  before: Siblings,
  target: ResourceRef,
  refs: readonly ResourceRef[],
): Siblings {
  const from = before.from
  const wanted = refKey(target)
  const at = refs.findIndex((ref) => refKey(ref) === wanted)
  if (at >= 0) return { refs, at, from }
  const places = new Map(refs.map((ref, index) => [refKey(ref), index]))
  let place = 0
  for (const ref of before.refs.slice(0, before.at).reverse()) {
    const index = places.get(refKey(ref))
    if (index === undefined) continue
    place = index + 1
    break
  }
  return {
    refs: [...refs.slice(0, place), target, ...refs.slice(place)],
    at: place,
    from,
    missing: true,
  }
}

const isSameOrder = (a: Siblings, b: Siblings) =>
  a.at === b.at &&
  a.missing === b.missing &&
  a.refs.length === b.refs.length &&
  a.refs.every((ref, at) => isSameResource(ref, b.refs[at]))

// The resource shown in the detail pane. Does not hold where it came from (usePlaceHistory does).
// Even after closing, it stays in shown until it has slid right and vanished (onClosed).
export function useDetailPane() {
  const [current, setCurrent] = useState<ShownDetail | null>(null)
  // Whether the Events tab also shows owned objects' events. While the pane is open, kept across
  // followed and returned destinations.
  const [ownedEvents, setOwnedEvents] = useState(true)
  const { shown, open, onClosed } = useClosingValue(current)
  const lastPane = useRef(0)
  // All decide the next from the previous value only, so calls from an old render still hit the
  // current pane
  const actions = useMemo(
    () => ({
      // Shows a resource after a list, search, map or create. If it is the same resource as shown,
      // the content is not rebuilt.
      // Returns the new number. If no pane is open, it appears with this number.
      start: (
        target: ResourceRef,
        expected?: DetailEntry["expected"],
        from?: Pick<DetailEntry, "tab" | "work" | "siblings" | "forbidden">,
      ) => {
        const pane = ++lastPane.current
        setOwnedEvents(true)
        setCurrent((current) => ({
          entry: { target, expected, ...from },
          pane:
            current && isSameResource(current.entry.target, target)
              ? current.pane
              : pane,
          moved: false,
        }))
        return pane
      },
      // Replaces with a neighboring resource in the list. The number does not change, so history
      // does not grow and the current one entry is replaced.
      step: (
        by: 1 | -1,
        tab: DetailTab,
        focus: NonNullable<DetailEntry["focus"]>,
      ) =>
        setCurrent((current) => {
          const siblings = current ? siblingsOf(current) : undefined
          const at = (siblings?.at ?? 0) + by
          const target = siblings?.refs[at]
          if (!current || !siblings || !target) return current
          return {
            entry: {
              target,
              tab,
              focus,
              siblings: { ...siblings, at, missing: undefined },
            },
            pane: current.pane,
            moved: false,
          }
        }),
      // The source list changed. Aligns the count, position and step destinations.
      // kind is the list's kind (null for search results). A list with no rows is not aligned
      // either if it is another kind.
      relist: (
        from: "list" | "search",
        refs: readonly ResourceRef[],
        kind: ResourceKind | null = null,
      ) =>
        setCurrent((current) => {
          const before = current && siblingsOf(current)
          if (!current || before?.from !== from) return current
          const { target } = current.entry
          // After switching the list to another kind, keep the list as at the time of opening
          if (kind && !isSameKind(kind, target.kind)) return current
          const relisted = relist(before, target, refs)
          return isSameOrder(before, relisted)
            ? current
            : { ...current, relisted }
        }),
      // Moves from the current resource to a related one. Does nothing after closing.
      push: (entry: DetailEntry) => {
        const pane = ++lastPane.current
        setCurrent((current) => current && { entry, pane, moved: true })
      },
      // The shown tab changed. Once-on-open actions (work screen, Forbidden text) are not repeated.
      showTab: (tab: DetailTab) =>
        setCurrent(
          (current) =>
            current && {
              ...current,
              entry: {
                ...current.entry,
                tab,
                work: undefined,
                forbidden: undefined,
              },
            },
        ),
      // Shows a history place again. Not compared with the reference uid.
      restore: (
        {
          target,
          tab,
          siblings,
          place,
        }: Pick<DetailEntry, "target" | "tab" | "siblings" | "place">,
        pane: number,
      ) =>
        setCurrent({
          // When the content is not rebuilt, only the written tab is switched to, so Overview is
          // written too
          entry: {
            target,
            tab: tab ?? "overview",
            siblings,
            place,
            returned: true,
          },
          pane,
          moved: true,
        }),
      close: () => setCurrent(null),
    }),
    [],
  )
  return { shown, open, onClosed, ownedEvents, setOwnedEvents, ...actions }
}
