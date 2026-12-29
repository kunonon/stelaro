import { useCallback, useEffect, useRef, useState } from "react"
import {
  AUTO_REFRESH_MS,
  useAutoRefresh,
} from "@/adapter/in/hooks/useAutoRefresh"
import { useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import { errorMessage, errorText } from "@/domain/error-text"
import { isSecretKind } from "@/domain/manifest"
import {
  eventUidOf,
  podQueryOf,
  resourceVersionOf,
  uidOf,
} from "@/domain/overview"
import { isPodNotReady } from "@/domain/pod-trouble"
import { isMissing } from "@/domain/refused"
import {
  EVENT_KIND,
  isSameKind,
  kindKey,
  NODE_KIND,
  PERSISTENT_VOLUME_CLAIM_KIND,
  POD_KIND,
  type ResourceRef,
  type ResourceTable,
} from "@/domain/resource"
import { fieldsFor, POD_TABLE_FIELDS } from "@/domain/row-fields"
import { fieldSelector } from "@/domain/search-query"
import { claimOf } from "@/domain/storage"
import { hasOwnedEvents } from "@/domain/workload-events"
import type { ClusterApi } from "@/port/cluster-api"

interface DetailState {
  // The newest object (resource returned by the API server). null until loaded. The version the
  // text being edited is based on is held by the editor's draft (useManifestEditor).
  object: unknown
  // Time object was last read (local clock, milliseconds). null until loaded.
  readAt: number | null
  // Time events were last read. Held apart from readAt because only object is re-read in the
  // background.
  eventsReadAt: number | null
  // Whether the last load failed and object is still the contents read before it. Unlike error, it
  // is not cleared during a re-read.
  readFailed: boolean
  // Reason a background re-read failed. Failures on open and reload go into error.
  refreshError: string
  // Whether a re-read found a different object (different uid) of the same name. object stays the
  // previous one and re-reading stops.
  recreated: boolean
  // Time it was last confirmed that this resource no longer exists. object keeps the contents read
  // before. null if it exists or is unknown.
  goneAt: number | null
  // Whether it was already gone when opened (goneAt is when it disappeared after being read).
  missing: boolean
  // Events about this resource.
  events: ResourceTable | null
  // Reason events could not be read. Like podsError, held in a form to follow "...: ". The
  // previously read table remains.
  eventsError: string
  // Table of Pods selected by podQueryOf (Pods under a Deployment and the like, Pods placed on a
  // Node). null for kinds that select no Pods and while never read. The previous table remains even
  // if a re-read fails.
  podTable: ResourceTable | null
  // Reason the Pod list could not be read. Held in a form to follow "...: " (first letter not
  // capitalized).
  podsError: string
  loading: boolean
  error: string
}

const EMPTY: DetailState = {
  object: null,
  readAt: null,
  eventsReadAt: null,
  readFailed: false,
  refreshError: "",
  recreated: false,
  goneAt: null,
  missing: false,
  events: null,
  eventsError: "",
  podTable: null,
  podsError: "",
  loading: true,
  error: "",
}

const nothing = async () => {}

// Interval for re-reading a resource that is gone. It is read only to notice that it was recreated
// under the same name, so it is long.
export const GONE_REFRESH_MS = 60_000

// Function that reads right now. Returns the read object, and rejects if unreadable. With pods,
// also re-reads the Pod list already read.
export type ReadNow = (options?: { pods?: boolean }) => Promise<unknown>

// fieldSelector that narrows to the target's events only. Empty if it cannot be narrowed or is not
// read here. For workloads that also show events of what is under them, the Events tab reads their
// own too (useWorkloadEvents). Only Node is filtered by kind and name, because events the kubelet
// emits on a Node do not have the Node's real uid (up to Kubernetes 1.34 uid holds the Node name,
// and from 1.35 it is empty). Narrows to those with an empty namespace, excluding events of a
// different namespaced kind (CRD) also named Node.
export function eventSelector(
  { kind, name }: ResourceRef,
  uid: string,
): string {
  if (hasOwnedEvents(kind)) return ""
  if (isSameKind(kind, NODE_KIND))
    return [
      fieldSelector("involvedObject.kind", NODE_KIND.kind),
      fieldSelector("involvedObject.name", name),
      fieldSelector("involvedObject.namespace", ""),
    ].join(",")
  return uid && fieldSelector("involvedObject.uid", uid)
}

// Reads the one resource shown in the detail pane, its events and a Pod list (the Pods under it, or
// those placed on that Node). `target` must be the same object while it refers to the same resource
// (a change re-reads). While live (contents determined by the object are on screen), re-reads the
// object in the background at the same interval as the list. When it depends on the current object,
// pass a function that receives the object. While livePods, also re-reads the Pod list together
// (and events for not-ready Pods and Pending PVCs). While watched (watching through after a save),
// the watcher reads the object and Pod list with refresh, so background re-reading is stopped to
// keep a single flow.
// - Secrets are not re-read (so as not to keep adding records of reading values to the API server's
//   audit log).
// - An object and Pod list never read are not re-read automatically (so that users without
//   permission do not keep adding failure records). Events of not-ready Pods and Pending PVCs are
//   treated the same and re-read after the object. Once read by reload, reloadPods or reloadEvents,
//   they are included from the next round. After failures following a successful read, keeps
//   re-reading, as the list does.
export function useResourceDetail(
  api: Pick<ClusterApi, "getResource" | "listResources">,
  connectionId: string,
  target: ResourceRef,
  live: boolean | ((object: unknown) => boolean) = false,
  watched = false,
  livePods = true,
) {
  const [state, setState] = useState<DetailState>(EMPTY)
  // Incremented every time a re-read is requested.
  const [generation, setGeneration] = useState(0)
  // Which resource the current state belongs to. A re-read carries over the previous contents, but
  // another resource does not. Selecting the same row again makes target a different object, so it
  // is compared by contents.
  const resource = `${connectionId}/${kindKey(target.kind)}/${target.namespace ?? ""}/${target.name}`
  const loaded = useRef(resource)
  // The last received object and the number of times it was replaced by replace. Held so that
  // response receivers read the current value without waiting for a render.
  const latest = useRef<{ object: unknown; replaced: number }>({
    object: null,
    replaced: 0,
  })
  // Whether to show the next read object even if it is a different one of the same name (showNew).
  // Kept until read.
  const wantsNew = useRef(false)
  // Whether the Pod list was ever read.
  const podsRead = useRef(false)
  // Whether events were ever read.
  const eventsRead = useRef(false)
  const readPods = useRef(nothing)
  const readEvents = useRef(nothing)
  const refreshQuietly = useRef(() => {})
  const readNow = useRef<ReadNow>(async () => latest.current.object)
  const following =
    (typeof live === "function" ? live(state.object) : live) &&
    !watched &&
    !isSecretKind(target.kind)
  // On returning from a tab that does not read the Pod list, re-reads without waiting for the usual
  // interval. Placed before useAutoRefresh below. The other way round, the re-read started first
  // would skip the Pod list.
  const wantsPods = useRef(livePods)
  const paused = useRefreshMode() === "paused"
  useEffect(() => {
    const returned = livePods && !wantsPods.current
    wantsPods.current = livePods
    if (returned && following && !paused) refreshQuietly.current()
  }, [livePods, following, paused])
  const scheduleRefresh = useAutoRefresh(
    following,
    () => refreshQuietly.current(),
    state.goneAt === null ? AUTO_REFRESH_MS : GONE_REFRESH_MS,
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-reads when generation changes
  useEffect(() => {
    // When switched to another resource, late previous results do not overwrite.
    let stale = false
    let cancelRefresh = () => {}
    // Whether the object is being read. If the first object could not be read, it stays set and
    // background re-reading does not start.
    let reading = true
    // Whether re-reading was stopped because it was recreated as a different object.
    let stopped = false
    // Whether this resource no longer exists. While it does not, only checks by the object whether
    // it was recreated, and does not read the Pod list.
    let gone = false
    if (loaded.current !== resource) {
      loaded.current = resource
      latest.current.object = null
      wantsNew.current = false
      podsRead.current = false
      eventsRead.current = false
      setState(EMPTY)
    } else {
      setState((current) => ({ ...current, loading: true, error: "" }))
    }

    // If replaced by replace after the request, the response may be from before the save, so the
    // replaced object is the result.
    const readObject = async () => {
      const { replaced } = latest.current
      const object = await api.getResource(connectionId, target)
      return latest.current.replaced === replaced
        ? object
        : latest.current.object
    }

    // If a previously read object disappeared, keeps only that fact and does not count it as a
    // failure.
    const lose = (cause: unknown) => {
      if (stale || latest.current.object === null || !isMissing(cause))
        return false
      gone = true
      setState((current) => ({
        ...current,
        goneAt: Date.now(),
        readFailed: false,
        refreshError: "",
        loading: false,
        error: "",
      }))
      return true
    }

    // Sequence number of object requests and the number of the request put into the UI. The
    // response of an earlier request does not overwrite the result of a later one.
    let asked = 0
    let accepted = 0
    // Puts the re-read object into the UI. A different one (different uid) is not put in. Taking it
    // in would allow Delete to remove a Pod different from the opened one. Shows the previous one
    // until the user sees the notice and asks (showNew).
    const accept = (object: unknown, turn: number) => {
      const before = latest.current.object
      if (stale || before === null || turn < accepted) return false
      accepted = turn
      if (uidOf(object) !== uidOf(before)) {
        stopped = true
        // The read succeeded, so the earlier failure is cleared. Keeping it would line up "not
        // found" with "there is now a different one".
        setState((current) => ({
          ...current,
          recreated: true,
          loading: false,
          goneAt: null,
          readFailed: false,
          refreshError: "",
          error: "",
        }))
        return false
      }
      gone = false
      // If unchanged, keeps the same object and does not rebuild the overview.
      const version = resourceVersionOf(object)
      if (version === "" || version !== resourceVersionOf(before))
        latest.current.object = object
      const shown = latest.current.object
      setState((current) => ({
        ...current,
        object: shown,
        readAt: Date.now(),
        goneAt: null,
        readFailed: false,
        refreshError: "",
        error: "",
      }))
      return true
    }
    // The caller reports failures, so the UI state is not changed here (only the fact that it no
    // longer exists is kept).
    readNow.current = async ({ pods = false } = {}) => {
      const turn = ++asked
      const object = await readObject().catch((cause) => {
        lose(cause)
        throw cause
      })
      accept(object, turn)
      if (pods && podsRead.current) void readPods.current()
      return object
    }

    // Reads only the Pod list. Even if it cannot be read, the resource itself is shown.
    let podRequests = 0
    readPods.current = async () => {
      const query = podQueryOf(latest.current.object)
      if (!query) return
      // When re-reads overlap, an older list requested earlier does not overwrite a later result.
      const request = ++podRequests
      const outdated = () => stale || request !== podRequests
      // If there is no table yet, clears the earlier reason during the re-read and returns to
      // loading.
      setState((current) =>
        current.podTable === null && current.podsError
          ? { ...current, podsError: "" }
          : current,
      )
      await api
        .listResources(
          connectionId,
          POD_KIND,
          query.fields,
          query.labels,
          query.namespace,
          fieldsFor(POD_KIND, POD_TABLE_FIELDS),
        )
        .then(
          (podTable) => {
            if (outdated()) return
            podsRead.current = true
            setState((current) => ({ ...current, podTable, podsError: "" }))
          },
          (cause) => {
            if (outdated()) return
            setState((current) => ({
              ...current,
              podsError: errorMessage(cause),
            }))
          },
        )
    }

    // Reads only events. Even if they cannot be read, the resource itself is shown. Events of a
    // namespaced target are in the same namespace, so reads within it.
    let eventRequests = 0
    readEvents.current = async () => {
      if (latest.current.object === null) return
      const selector = eventSelector(target, eventUidOf(latest.current.object))
      if (!selector) return
      const request = ++eventRequests
      const outdated = () => stale || request !== eventRequests
      await api
        .listResources(
          connectionId,
          EVENT_KIND,
          selector,
          undefined,
          target.namespace ?? undefined,
        )
        .then(
          (events) => {
            if (outdated()) return
            eventsRead.current = true
            setState((current) => ({
              ...current,
              events,
              eventsReadAt: Date.now(),
              eventsError: "",
            }))
          },
          (cause) => {
            if (outdated()) return
            setState((current) => ({
              ...current,
              eventsError: errorMessage(cause),
            }))
          },
        )
    }

    // Schedules the next after finishing reading.
    const finish = () => {
      reading = false
      if (!stale && !stopped) cancelRefresh = scheduleRefresh()
    }

    refreshQuietly.current = () => {
      if (reading || stopped) return
      reading = true
      cancelRefresh()
      const turn = ++asked
      const object = readObject().then(
        (object) => {
          if (!accept(object, turn)) return
          // For a Pod that is not ready and a PVC waiting to bind, Warning events are also shown in
          // the overview. Leaving them stale would make it look as if there is no reason even after
          // a failure appears later.
          if (
            wantsPods.current &&
            eventsRead.current &&
            ((isSameKind(target.kind, POD_KIND) &&
              isPodNotReady(latest.current.object)) ||
              (isSameKind(target.kind, PERSISTENT_VOLUME_CLAIM_KIND) &&
                claimOf(latest.current.object).phase === "Pending"))
          )
            return readEvents.current()
        },
        (cause) => {
          if (stale || lose(cause)) return
          setState((current) => ({
            ...current,
            readFailed: true,
            // While a Refresh failure is shown, the same thing is not shown in two places.
            refreshError: current.error ? "" : errorMessage(cause),
          }))
        },
      )
      const pods = wantsPods.current && podsRead.current && !gone
      Promise.all([object, pods && readPods.current()]).then(finish)
    }

    const turn = ++asked
    readObject().then(
      (read) => {
        if (stale) return
        const before = latest.current.object
        const replaced = before !== null && uidOf(read) !== uidOf(before)
        // If not asked, does not silently switch to a different object, as with background
        // re-reads.
        if (replaced && !wantsNew.current) {
          accept(read, Math.max(accepted, turn))
          return finish()
        }
        wantsNew.current = false
        // If the response of a later refresh arrived while reading, that one is newer.
        const late = turn < accepted && !replaced
        const object = late ? before : read
        accepted = Math.max(accepted, turn)
        // If recreated under the same name, events of the previous object are not shown as events
        // of the new one.
        const recreated = uidOf(object) !== uidOf(latest.current.object)
        if (recreated) eventsRead.current = false
        latest.current.object = object
        const hasPods = podQueryOf(object) !== null
        if (!hasPods) podsRead.current = false
        const hasEvents = eventSelector(target, eventUidOf(object)) !== ""
        // On a re-read, Pods and events keep the previous ones until the new list arrives.
        // Returning them to empty would stop log following and remove the lines read.
        setState((current) => ({
          object,
          readAt: Date.now(),
          eventsReadAt: current.eventsReadAt,
          readFailed: false,
          refreshError: "",
          recreated: late && current.recreated,
          goneAt: null,
          missing: false,
          loading: false,
          error: "",
          podTable: hasPods ? current.podTable : null,
          podsError: "",
          events: hasEvents && !recreated ? current.events : null,
          eventsError: "",
        }))
        readPods.current().then(finish)
        void readEvents.current()
      },
      (cause) => {
        if (stale) return
        if (lose(cause)) return finish()
        // Keeps the read contents and shows only the reason. Removing them would take away the
        // screen of a connected terminal and the cursor being edited.
        setState((current) => ({
          ...current,
          readFailed: true,
          refreshError: "",
          loading: false,
          missing: latest.current.object === null && isMissing(cause),
          error: errorText(cause),
        }))
        if (latest.current.object !== null) finish()
      },
    )
    return () => {
      stale = true
      cancelRefresh()
    }
  }, [api, connectionId, target, generation, scheduleRefresh])

  const { podTable } = state

  return {
    ...state,
    // Whether the list was cut off at the limit and only the head is held.
    podsTruncated: podTable?.truncated ?? false,
    // Re-reads the current resource. If it became a different one of the same name, keeps the
    // previous one and sets recreated.
    reload: () => setGeneration((current) => current + 1),
    // Re-reads and shows it even if it became a different one of the same name.
    showNew: () => {
      wantsNew.current = true
      setGeneration((current) => current + 1)
    },
    // Re-reads only the Pod list (picks up Pods replaced by a rollout, reads again a list that
    // could not be read). Does nothing until the object is read, or for kinds that select no Pods.
    reloadPods: () => readPods.current(),
    // Re-reads only events. Does nothing until the object is read.
    reloadEvents: () => void readEvents.current(),
    // Shows a new object read by another read (watching through after a change). source is not
    // touched, so edits remain. If changed, also re-reads the Pod list under it (so that it does
    // not disagree with progress even when the refresh mode is Paused).
    show: (object: unknown) => {
      const before = latest.current.object
      if (
        uidOf(object) !== uidOf(before) ||
        resourceVersionOf(object) === resourceVersionOf(before)
      )
        return
      latest.current.object = object
      setState((current) => ({ ...current, object, readAt: Date.now() }))
      if (podsRead.current) void readPods.current()
    },
    // Reads right now regardless of the refresh mode. Used on a save conflict and for watching
    // through after a save.
    refresh: useCallback<ReadNow>((options) => readNow.current(options), []),
    // Replaces with the saved resource (holds the new resourceVersion without re-reading).
    replace: (object: unknown) => {
      latest.current.object = object
      latest.current.replaced += 1
      setState((current) => ({
        ...current,
        object,
        readAt: Date.now(),
        goneAt: null,
        readFailed: false,
        refreshError: "",
      }))
    },
  }
}
