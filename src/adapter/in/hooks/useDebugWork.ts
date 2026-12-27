import { useEffect, useMemo, useRef, useState } from "react"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import type { DetailWorkFrame } from "@/adapter/in/hooks/useDetailWorks"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  podOrigin,
  type TemporaryPods,
} from "@/adapter/in/hooks/useTemporaryPods"
import { changeQuestion } from "@/domain/change-question"
import { type DebugCopy, debugCopyOf } from "@/domain/debug-copy"
import {
  DEFAULT_DEBUG_IMAGE,
  type DebugProfile,
  definedUser,
  isRunning,
  parseUserId,
  type SecurityContext,
  securityContextOf,
  type VolumeMount,
  volumeMountsOf,
} from "@/domain/debug-profile"
import { record, text } from "@/domain/json"
import {
  type SecurityNotice,
  securityNotice,
} from "@/domain/pod-security-level"
import { isSameKind, NAMESPACE_KIND, POD_KIND } from "@/domain/resource"
import { nameSuffix, temporaryPodName } from "@/domain/temporary-pod"
import type { TerminalMode } from "@/port/cluster-api"

// What the detail pane and tab pass to the Debug work screen
export interface DebugInput {
  connectionName: string
  // The container selected on the Terminal tab
  container: string
  // The typed image. The tab holds it and carries it over even after closing the pane.
  image: string
  onImageChange: (image: string) => void
  // Images registered in settings. The first is the default.
  images: readonly string[]
  temporaryPods: Pick<TemporaryPods, "create">
  // Opens a terminal. The work screen is closed before calling.
  onConnect: (pod: string, container: string, mode: TerminalMode) => void
}

export interface DebugWork extends DetailWorkFrame {
  question: string
  container: string
  running: boolean
  image: string
  defaultImage: string
  images: readonly string[]
  onImageChange: (image: string) => void
  profile: DebugProfile
  onProfileChange: (profile: DebugProfile) => void
  // The securityContext to add. null if none.
  securityContext: SecurityContext | null
  notice: SecurityNotice
  more: boolean
  onMoreChange: (open: boolean) => void
  userId: string
  userIdError: string
  definedUser: number | null
  // As is, an image running as root cannot start (restricted, and no user ID anywhere)
  mayRunAsRoot: boolean
  onUserIdChange: (userId: string) => void
  mountVolumes: boolean
  onMountVolumesChange: (mount: boolean) => void
  mounts: VolumeMount[]
  skippedMounts: VolumeMount[]
  copying: boolean
  onCopyingChange: (copying: boolean) => void
  copy: DebugCopy
  copyName: string
  keepInit: boolean
  onKeepInitChange: (keep: boolean) => void
  // Whether the tab cannot change the cluster
  readOnly: boolean
  // Why it cannot start. null if none.
  blocked: string | null
  // Whether it is waiting for the copy creation response
  creating: boolean
  // Why the copy could not be created
  error: string
  onStart: () => void
}

// The Debug work screen. Shows what will be added before starting either adding an ephemeral
// container or making a copy.
export function useDebugWork(
  context: DetailContext & { debug: DebugInput; closeWork: () => void },
  open: boolean,
): DebugWork | null {
  const { api, connectionId, target, object, debug } = context
  const { container } = debug
  const namespace = target.namespace ?? ""
  const isPod = isSameKind(target.kind, POD_KIND)
  const [profile, setProfile] = useState<DebugProfile>("general")
  const [userId, setUserId] = useState("")
  const [mountVolumes, setMountVolumes] = useState(false)
  const [copying, setCopying] = useState(false)
  const [keepInit, setKeepInit] = useState(true)
  // null if open/closed has not been chosen. A container that is not running often cannot be
  // examined without a copy, so it starts open.
  const [more, setMore] = useState<boolean | null>(null)
  const [suffix, setSuffix] = useState(() => nameSuffix())
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState("")
  // Whether this screen is still open when the response arrives
  const latest = useRef({ open })
  latest.current = { open }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const labels = useRead(
    open && isPod
      ? () =>
          api.readObject(
            connectionId,
            { kind: NAMESPACE_KIND, namespace: null, name: namespace },
            ["metadata/labels"],
          )
      : null,
    {
      key: `${connectionId}/${namespace}`,
      every: "open",
      active: context.active,
      reloads: context.reconnects,
    },
  )
  const copyName = temporaryPodName(target.name, "debug", suffix)
  const copy = useMemo(
    () => debugCopyOf(object, { container, name: copyName, keepInit }),
    [object, container, copyName, keepInit],
  )
  if (!isPod || object === null || !namespace) return null

  const spec = record(record(object).spec)
  const uid = text(record(record(object).metadata).uid)
  const user = parseUserId(userId, profile)
  const securityContext = securityContextOf(profile, user.userId)
  const running = isRunning(object, container)
  const { mounts, skipped } = volumeMountsOf(object, container)
  const defaultImage = debug.images[0] ?? DEFAULT_DEBUG_IMAGE
  const known = labels.value !== null || labels.error !== ""
  const notice = known
    ? securityNotice({
        namespace,
        labels: record(record(labels.value?.object).metadata).labels,
        error: labels.value === null ? labels.error : "",
        spec: copying ? copy.manifest.spec : spec,
        added: copying ? undefined : securityContext,
      })
    : {
        warning: false,
        text: `Checking the Pod Security level of namespace ${namespace}…`,
      }
  const blocked = context.lost
    ? "This pod was deleted or created again. Go back and open the new one."
    : !container
      ? "Select a container in the Terminal tab first."
      : !copying && user.error
        ? user.error
        : creating
          ? "Creating the copy…"
          : null

  const start = async () => {
    if (blocked || context.readOnly) return
    setError("")
    if (!copying) {
      context.closeWork()
      debug.onConnect(target.name, container, {
        kind: "debug",
        uid,
        image: debug.image.trim() || defaultImage,
        securityContext,
        volumeMounts: mountVolumes ? mounts : [],
      })
      return
    }
    setCreating(true)
    const created = await debug.temporaryPods.create(
      copy.manifest,
      {
        purpose: "debug-copy",
        origin: podOrigin(namespace, target.name),
        container,
      },
      () => mounted.current && latest.current.open,
    )
    // A response after closing the pane does not connect. The copy's name remains on the tab's row.
    if (!mounted.current) return
    setCreating(false)
    // The next cannot be created with the same name
    setSuffix(nameSuffix())
    // If the user went Back while waiting, do not connect, so as not to close the terminal opened
    // there.
    // Why it could not be created is shown on the tab's row.
    if (!latest.current.open) return
    if ("error" in created) {
      setError(created.error)
      return
    }
    context.closeWork()
    debug.onConnect(copyName, container, {
      kind: "temporary",
      uid: created.uid,
    })
  }

  return {
    title: "Debug",
    // Unsent input remains after leaving the screen
    dirty: false,
    discard: () => setError(""),
    question: changeQuestion({
      action: copying ? "Create a debug copy of" : "Add a debug container to",
      kind: "pod",
      name: target.name,
      namespace,
      connection: debug.connectionName,
    }),
    container,
    running,
    image: debug.image,
    defaultImage,
    images: debug.images,
    onImageChange: debug.onImageChange,
    profile,
    onProfileChange: setProfile,
    securityContext,
    notice,
    // The copy's content is always shown before creating
    more: copying || (more ?? !running),
    // Stays open while a copy is selected. If closing were remembered, the whole section would
    // close when the copy is dropped.
    onMoreChange: (open) => {
      if (!copying) setMore(open)
    },
    userId,
    userIdError: user.error,
    definedUser: definedUser(object, container),
    mayRunAsRoot:
      profile === "restricted" &&
      user.userId === null &&
      !record(spec.securityContext).runAsUser,
    onUserIdChange: setUserId,
    mountVolumes,
    onMountVolumesChange: setMountVolumes,
    mounts,
    skippedMounts: skipped,
    copying,
    onCopyingChange: (next) => {
      setCopying(next)
      // The choice is inside More options, so keep it open after dropping it too
      setMore(true)
    },
    copy,
    copyName,
    keepInit,
    onKeepInitChange: setKeepInit,
    readOnly: context.readOnly,
    blocked,
    creating,
    error,
    onStart: () => void start(),
  }
}
