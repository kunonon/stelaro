import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { TEMPORARY_NAMES } from "@/adapter/in/components/temporary-pod-names"
import { useProgress } from "@/adapter/in/hooks/useProgress"
import {
  type AccessQuestion,
  decisionAnswer,
  deniedText,
  podNeeds,
} from "@/domain/access"
import { mayHaveApplied } from "@/domain/change"
import { errorMessage } from "@/domain/error-text"
import { list, record, text } from "@/domain/json"
import { POD_KIND } from "@/domain/resource"
import type { TemporaryPod } from "@/domain/saved-cluster"
import {
  endsPod,
  isTemporaryPurpose,
  stopsOnReadOnly,
  TEMPORARY_LABEL,
  type TemporaryPurpose,
  type TerminalEnd,
} from "@/domain/temporary-pod"
import type { ClusterApi } from "@/port/cluster-api"

// Temporary Pods created in this tab. Removed from the list once deleted or decided to keep.
export interface TemporaryPodEntry {
  // Row marker. Recreating with the same name can line up rows with the same name.
  id: string
  namespace: string
  name: string
  purpose: TemporaryPurpose
  // Created at a previous launch or in a closed tab. Only those matching the uid saved in settings
  // are put in.
  earlier: boolean
  // creating is waiting for the response, unconfirmed is that creation could not be verified,
  // deleting is waiting for the delete request's response, undeleted is that disappearance could
  // not be verified, checking is verifying after Read-only whether Rust deleted it, unread is that
  // whether a previously created one still exists could not be read, failed is that it could not be
  // created (kept only when the creating screen can no longer show the reason).
  state:
    | "creating"
    | "ready"
    | "deleting"
    | "unconfirmed"
    | "undeleted"
    | "checking"
    | "unread"
    | "failed"
  // Empty until created and when it could not be verified.
  uid: string
  // Rust's cleanup registration. null if none.
  holdId: number | null
  // Whether Rust deletes it when this tab is closed and when the app quits. Released by Read-only
  // and not restored by returning to Writable.
  held: boolean
  // Marker (such as podOrigin) of the detail pane showing the row (the copy's source Pod, that Pod,
  // a Node and so on), and the container to attach to.
  origin: string
  container: string
  // Reason it could not be created, deleted or verified.
  error: string
  // Reason delete permission was found missing. null if unknown or present.
  denied: string | null
  // What is known to be undeletable for now. signIn may become deletable by reconnecting. Automatic
  // deletion on close is refused the same way.
  undeletable: "signIn" | "denied" | null
}

export type CreatedPod = { uid: string } | { error: string }

// Marker of the detail pane showing the row, so as not to mix with another kind of the same name.
export const podOrigin = (namespace: string, name: string) =>
  `pod ${namespace}/${name}`
export const nodeOrigin = (name: string) => `node ${name}`
export const deploymentOrigin = (namespace: string, name: string) =>
  `deployment ${namespace}/${name}`

// Decides whether a previously created one still exists by reading only these.
const LEFT_FIELDS = [
  "metadata/uid",
  "metadata/labels",
  "metadata/deletionTimestamp",
  "spec/nodeName",
  "spec/containers/name",
]

// Time after Read-only until the delete request is regarded as not having arrived.
const DELETE_SEEN_MS = 15_000

export interface SavedTemporaryPods {
  // Pods created by this app and saved in settings per connection target, whose disappearance has
  // not been confirmed.
  pods: readonly TemporaryPod[]
  change: (make: (current: TemporaryPod[]) => TemporaryPod[]) => void
  // Whether another tab of the same connection target holds it now.
  isHeldElsewhere: (uid: string) => boolean
}

// The tab holds temporary Pods the app created, so as to keep showing their names even when the
// pane is closed or another resource is opened. Both the place that creates and the place that
// deletes have Rust check writability.
export function useTemporaryPods(
  api: Pick<
    ClusterApi,
    | "createTemporaryPod"
    | "releaseTemporaryPod"
    | "deleteObject"
    | "readObject"
    | "reviewAccess"
  >,
  connectionId: string,
  readOnly: boolean,
  saved: SavedTemporaryPods,
  {
    rejected = false,
    reconnects = 0,
  }: {
    // Whether the API server is refusing authentication, or requests are stopped due to auth
    // command failure.
    rejected?: boolean
    // Number of successful reconnects. When it advances, re-reads what could not be read and asks
    // again whether it can be deleted.
    reconnects?: number
  },
  // When creating or deleting. Re-reads the shown list.
  onChanged: () => void,
) {
  const [pods, setPods] = useState<TemporaryPodEntry[]>([])
  // The uid of Pods that were deleted. The terminal status line says that it was deleted.
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set())
  const latest = useRef({ pods, saved, onChanged })
  useLayoutEffect(() => {
    latest.current = { pods, saved, onChanged }
  })
  // The number of times it became read-only. When the response arrives, this shows whether it
  // happened while creating.
  const locks = useRef(0)
  const update = useCallback(
    (id: string, change: Partial<TemporaryPodEntry> | null) =>
      setPods((current) =>
        current.flatMap((entry) =>
          entry.id !== id
            ? [entry]
            : change === null
              ? []
              : [{ ...entry, ...change }],
        ),
      ),
    [],
  )
  useLayoutEffect(() => {
    if (!readOnly) return
    locks.current += 1
    // Rust has removed the registration.
    setPods((current) =>
      current.some(({ held }) => held)
        ? current.map((entry) => ({
            ...entry,
            held: false,
            holdId: null,
            ...(entry.held &&
              entry.uid !== "" &&
              stopsOnReadOnly(entry.purpose) && { state: "checking" }),
          }))
        : current,
    )
  }, [readOnly])

  // true when it turns out to be impossible. false when the answer is uncertain or cannot be asked.
  const isDenied = async (question: AccessQuestion): Promise<boolean> => {
    try {
      const outcome = await api.reviewAccess(connectionId, question)
      return outcome.kind === "read" && decisionAnswer(outcome) === "denied"
    } catch {
      return false
    }
  }
  // The reason Attach turned out to be impossible. null when unknown or possible.
  const attachDenied = async (
    namespace: string,
    name: string,
  ): Promise<string | null> => {
    for (const { verb, subresource } of podNeeds("attach")) {
      const question: AccessQuestion = {
        verb,
        subresource,
        group: "",
        resource: "pods",
        namespace,
        name,
      }
      if (await isDenied(question))
        return deniedText({ ...question, name: undefined })
    }
    return null
  }
  // Asks whether it can be deleted. When unknown, treats it as deletable (Rust tries when closing).
  const checkDeletion = async (
    entry: Pick<TemporaryPodEntry, "id" | "namespace" | "name">,
  ) => {
    const question: AccessQuestion = {
      verb: "delete",
      group: "",
      resource: "pods",
      namespace: entry.namespace,
      name: entry.name,
    }
    if (await isDenied(question))
      update(entry.id, {
        denied: deniedText({ ...question, name: undefined }),
        undeletable: "denied",
      })
  }
  // After reconnecting, forget the rejections of the previous authentication and ask again whether
  // it can be deleted.
  const seen = useRef(reconnects)
  // biome-ignore lint/correctness/useExhaustiveDependencies: run only once on reconnect
  useEffect(() => {
    if (seen.current === reconnects) return
    seen.current = reconnects
    setPods((current) =>
      current.map((entry) =>
        entry.undeletable === null
          ? entry
          : { ...entry, denied: null, undeletable: null, error: "" },
      ),
    )
    for (const entry of pods) if (entry.uid) void checkDeletion(entry)
  }, [reconnects])

  // It is gone, or the user decided to keep it. Do not ask again.
  const forget = useCallback((uid: string) => {
    if (uid)
      latest.current.saved.change((current) =>
        current.some((pod) => pod.uid === uid)
          ? current.filter((pod) => pod.uid !== uid)
          : current,
      )
  }, [])
  const gone = useCallback(
    (entry: TemporaryPodEntry) => {
      forget(entry.uid)
      if (entry.uid) setRemoved((current) => new Set([...current, entry.uid]))
      update(entry.id, null)
      latest.current.onChanged()
    },
    [forget, update],
  )
  const find = useCallback(
    async ({ namespace, name, uid }: TemporaryPod) => {
      const outcome = await api.readObject(
        connectionId,
        { kind: POD_KIND, namespace, name },
        LEFT_FIELDS,
      )
      if (outcome.kind === "refused")
        return outcome.code === 404
          ? ({ kind: "gone" } as const)
          : ({
              kind: "unread",
              error: outcome.error,
              retryable: outcome.retryable,
            } as const)
      const metadata = record(record(outcome.object).metadata)
      return text(metadata.uid) === uid
        ? ({ kind: "found", object: record(outcome.object), metadata } as const)
        : ({ kind: "gone" } as const)
    },
    [api, connectionId],
  )

  // Read what Rust should have deleted on becoming read-only until it disappears.
  const checking = pods.filter(({ state }) => state === "checking")
  const checkedSince = useRef(0)
  const isChecking = checking.length > 0
  useLayoutEffect(() => {
    if (isChecking) checkedSince.current = Date.now()
  }, [isChecking])
  const watch = useProgress(
    isChecking
      ? async () => {
          for (const entry of checking) {
            const found = await find(entry).catch(
              (cause) =>
                ({
                  kind: "unread",
                  error: errorMessage(cause),
                  retryable: false,
                }) as const,
            )
            if (found.kind === "gone") gone(entry)
            else if (found.kind === "unread") {
              if (!found.retryable)
                update(entry.id, {
                  state: "undeleted",
                  error: found.error,
                })
            } else if (
              !found.metadata.deletionTimestamp &&
              Date.now() - checkedSince.current > DELETE_SEEN_MS
            )
              update(entry.id, { state: "ready" })
          }
        }
      : null,
    // Whether it has finished is decided on the line side (state). When all are settled, read
    // becomes null above and it stops.
    () => ({ tone: "progress", text: "Checking" }),
    checking.map(({ id }) => id).join(" "),
  )
  // If it does not disappear after 10 minutes of reading, treat it as not confirmed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run only once when reading stops
  useEffect(() => {
    if (!watch.stopped) return
    for (const entry of checking) update(entry.id, { state: "undeleted" })
  }, [watch.stopped])

  // Reads only once per item whether what was created earlier still exists (the settings may finish
  // loading after the connection).
  // What could not be read is read again after reconnecting.
  const looked = useRef({ reconnects, uids: new Set<string>() })
  const savedUids = saved.pods.map(({ uid }) => uid).join(" ")
  // biome-ignore lint/correctness/useExhaustiveDependencies: read only on connect and on reconnect
  useEffect(() => {
    const { pods, saved } = latest.current
    const { uids } = looked.current
    if (looked.current.reconnects !== reconnects) {
      looked.current.reconnects = reconnects
      for (const { state, uid } of pods)
        if (state === "unread") uids.delete(uid)
    }
    for (const pod of saved.pods) {
      const own = pods.some(
        ({ uid, state }) => uid === pod.uid && state !== "unread",
      )
      if (own || uids.has(pod.uid)) continue
      uids.add(pod.uid)
      // Something another tab is using is not a leftover.
      if (saved.isHeldElsewhere(pod.uid)) continue
      const show = (entry: Partial<TemporaryPodEntry>) =>
        setPods((current) => [
          ...current.filter(({ uid }) => uid !== pod.uid),
          {
            ...pod,
            id: pod.uid,
            purpose: "run",
            earlier: true,
            state: "ready",
            holdId: null,
            held: false,
            origin: "",
            container: "",
            error: "",
            denied: null,
            undeletable: null,
            ...entry,
          },
        ])
      void find(pod).then(
        (found) => {
          if (found.kind === "gone") {
            forget(pod.uid)
            update(pod.uid, null)
            return
          }
          if (found.kind === "unread")
            return show({ state: "unread", error: found.error })
          // Do not ask about something that is being deleted. It is removed from the settings once
          // the next connection confirms that it is gone.
          if (found.metadata.deletionTimestamp) return
          if (latest.current.saved.isHeldElsewhere(pod.uid)) return
          const purpose = record(found.metadata.labels)[TEMPORARY_LABEL]
          const spec = record(found.object.spec)
          show({
            purpose: isTemporaryPurpose(purpose) ? purpose : "run",
            origin:
              purpose === "node-shell"
                ? nodeOrigin(text(spec.nodeName))
                : purpose === "run"
                  ? podOrigin(pod.namespace, pod.name)
                  : "",
            container: text(record(list(spec.containers)[0]).name),
          })
          void checkDeletion({ ...pod, id: pod.uid })
        },
        (cause) => show({ state: "unread", error: errorMessage(cause) }),
      )
    }
  }, [reconnects, savedUids])

  const release = (holdId: number | null) => {
    if (holdId !== null) void api.releaseTemporaryPod(connectionId, holdId)
  }

  const made = useRef(0)
  const create = async (
    manifest: Record<string, unknown>,
    {
      purpose,
      origin,
      container,
    }: Pick<TemporaryPodEntry, "purpose" | "origin" | "container">,
    // Whether the screen that made the request can still show why creation failed. If it cannot,
    // leave it on the tab's line.
    showsError: () => boolean,
  ): Promise<CreatedPod> => {
    const metadata = record(manifest.metadata)
    const entry: TemporaryPodEntry = {
      id: `new ${++made.current}`,
      namespace: text(metadata.namespace),
      name: text(metadata.name),
      purpose,
      earlier: false,
      state: "creating",
      uid: "",
      holdId: null,
      held: true,
      origin,
      container,
      error: "",
      denied: null,
      undeletable: null,
    }
    const key = entry.id
    const lockedBefore = locks.current
    const nothingCreated = (reason: string): CreatedPod => {
      update(
        key,
        showsError() ? null : { state: "failed", held: false, error: reason },
      )
      return { error: `Nothing was created: ${reason}` }
    }
    setPods((current) => [...current, entry])
    try {
      const { outcome, holdId } = await api.createTemporaryPod(
        connectionId,
        purpose,
        manifest,
      )
      if (outcome.kind === "done") {
        const uid = text(record(record(outcome.object).metadata).uid)
        // If it became read-only while waiting, release the registration even if there is one,
        // because the user was already told that the Pod will remain.
        const locked = locks.current !== lockedBefore
        if (locked) release(holdId)
        const held = holdId !== null && !locked
        // It was created with the same name, so the Pod created earlier under that name no longer
        // exists.
        for (const before of latest.current.pods)
          if (
            before.id !== key &&
            before.state !== "creating" &&
            before.namespace === entry.namespace &&
            before.name === entry.name
          ) {
            release(before.holdId)
            gone(before)
          }
        update(key, {
          // Even if it became read-only before the response, Rust has already deleted what should
          // be deleted.
          state: !held && stopsOnReadOnly(purpose) ? "checking" : "ready",
          uid,
          held,
          holdId: held ? holdId : null,
        })
        saved.change((current) => [
          ...current,
          { namespace: entry.namespace, name: entry.name, uid },
        ])
        latest.current.onChanged()
        if (held) void checkDeletion({ ...entry, id: key })
        return { uid }
      }
      const reason = errorMessage(outcome.error)
      if (outcome.kind === "unanswered" || mayHaveApplied(outcome.code)) {
        update(key, { state: "unconfirmed", held: false, error: reason })
        return {
          error: `Could not confirm whether the ${TEMPORARY_NAMES[purpose].short} was created: ${reason}`,
        }
      }
      return nothingCreated(reason)
    } catch (cause) {
      // Not sent.
      return nothingCreated(errorMessage(cause))
    }
  }

  const remove = async (entry: TemporaryPodEntry) => {
    const key = entry.id
    update(key, {
      state: "deleting",
      error: "",
      undeletable: entry.denied === null ? null : "denied",
    })
    const { namespace, name, uid } = entry
    const failed = (error: string, code: number | null = null) =>
      update(key, {
        state: "ready",
        error,
        ...(code === 401 && { undeletable: "signIn" }),
        ...(code === 403 && { undeletable: "denied" }),
      })
    try {
      const outcome = await api.deleteObject(
        connectionId,
        { kind: POD_KIND, namespace, name, uid },
        { purpose: "delete" },
      )
      // If it has been replaced by another Pod, what was created no longer exists.
      if (
        outcome.kind === "done" ||
        (outcome.kind === "rejected" && outcome.replaced)
      ) {
        release(entry.holdId)
        gone(entry)
      } else if (
        outcome.kind === "unanswered" ||
        mayHaveApplied(outcome.code)
      ) {
        update(key, { state: "undeleted", error: errorMessage(outcome.error) })
      } else failed(errorMessage(outcome.error), outcome.code)
    } catch (cause) {
      failed(errorMessage(cause))
    }
  }

  // Marks the detail pane that is showing the line, so that only one place shows it.
  const [shown, setShown] = useState<string | null>(null)

  return {
    pods: rejected
      ? pods.map((entry) => ({
          ...entry,
          // If it is known that there is no permission, reconnecting still cannot delete it.
          undeletable: entry.undeletable ?? ("signIn" as const),
        }))
      : pods,
    removed,
    attachDenied,
    create,
    remove,
    // The terminal connected to that Pod has ended. Depending on the purpose, delete it next.
    onTerminalEnd: (uid: string) => (by: TerminalEnd) => {
      const entry = latest.current.pods.find((pod) => pod.uid === uid)
      if (entry?.state === "ready" && endsPod(entry.purpose, by))
        void remove(entry)
    },
    // Decides to keep it. It is not deleted on close and is not asked about again. Also used to
    // remove lines for what could not be confirmed and what could not be created.
    keep: (entry: TemporaryPodEntry) => {
      release(entry.holdId)
      // What could not be read for existence is checked again on the next connection.
      if (entry.state !== "unread") forget(entry.uid)
      update(entry.id, null)
    },
    shown,
    setShown,
  }
}

export type TemporaryPods = ReturnType<typeof useTemporaryPods>

// Tells the tab that the detail pane is showing a line. null when it is not. Cleared when the pane
// unmounts.
export function useShownOrigin(
  setShown: TemporaryPods["setShown"],
  origin: string | null,
) {
  useEffect(() => {
    setShown(origin)
  }, [setShown, origin])
  useEffect(() => () => setShown(null), [setShown])
}
