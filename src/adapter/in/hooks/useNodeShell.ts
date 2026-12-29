import { useEffect, useRef, useState } from "react"
import type { AccessMemory } from "@/adapter/in/hooks/access-memory"
import { heldRefusals, listOf } from "@/adapter/in/hooks/held-refusals"
import {
  NODE_SHELL_NEEDS,
  useDetailAccess,
} from "@/adapter/in/hooks/useDetailAccess"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  nodeOrigin,
  type TemporaryPods,
} from "@/adapter/in/hooks/useTemporaryPods"
import { changeQuestion } from "@/domain/change-question"
import { DEFAULT_DEBUG_IMAGE } from "@/domain/debug-profile"
import { record, text } from "@/domain/json"
import { toYaml } from "@/domain/manifest"
import {
  NODE_SHELL_CONTAINER,
  type NodeAccess,
  nodeShellName,
  nodeShellPod,
  nodeShellProblem,
} from "@/domain/node-shell"
import {
  type SecurityNotice,
  securityNotice,
} from "@/domain/pod-security-level"
import {
  isSameKind,
  NAMESPACE_KIND,
  NODE_KIND,
  POD_KIND,
  type ResourceRow,
} from "@/domain/resource"
import type { ServerVersion } from "@/domain/server-version"
import { nameSuffix, TEMPORARY_LABEL } from "@/domain/temporary-pod"

// Length of the wait for typing to finish, so that the namespace is not read on every keystroke.
const TYPING_MS = 500

export interface NodeShellInput {
  // Whether the Node's Terminal tab is on screen.
  shown: boolean
  connectionName: string
  // The typed image. The tab holds the same value as Debug.
  image: string
  onImageChange: (image: string) => void
  images: readonly string[]
  // The initially selected namespace, and candidates.
  namespace: string
  namespaces: readonly string[]
  version: ServerVersion | null
  // Reason objects in that namespace cannot be changed. null if they can. A Node has no namespace,
  // so it is decided by where the Pod is created.
  lockOf: (namespace: string) => string | null
  temporaryPods: Pick<TemporaryPods, "create" | "pods" | "removed">
  // Answers about the user's own permissions. Shared within the tab.
  ownAccess: AccessMemory
  // Opens the terminal of the created Pod.
  onConnect: (pod: {
    namespace: string
    name: string
    container: string
    uid: string
  }) => void
}

export interface NodeShell {
  question: string
  image: string
  defaultImage: string
  images: readonly string[]
  onImageChange: (image: string) => void
  namespace: string
  namespaces: readonly string[]
  onNamespaceChange: (namespace: string) => void
  access: NodeAccess
  onAccessChange: (access: NodeAccess) => void
  // Full YAML of the Pod to create.
  yaml: string
  notice: SecurityNotice
  lock: string | null
  // Reason it cannot start. null if none.
  blocked: string | null
  // Warning about permissions that might prevent connecting. Empty if none.
  accessNote: string
  // Asks again after permission has been granted.
  refreshAccess: () => void
  creating: boolean
  error: string
  onStart: () => void
  // Investigation Pods left on this Node that are not known to belong to this tab.
  others: {
    pods: { namespace: string; name: string }[]
    // That it could not be read, or only some namespaces were read. Empty if neither.
    note: string
    // Whether it is being read for the first time.
    reading: boolean
  }
}

const left = (row: ResourceRow) =>
  !record(record(row.object).metadata).deletionTimestamp

// Values of the screen that creates a Pod to investigate a Node and enters it. null if not a Node.
export function useNodeShell(
  context: DetailContext,
  input: NodeShellInput,
): NodeShell | null {
  const { api, connectionId, target, object, lost, reconnects, refusals } =
    context
  const isNode = isSameKind(target.kind, NODE_KIND)
  const { shown, temporaryPods } = input
  const [namespace, setNamespace] = useState(input.namespace)
  const [settled, setSettled] = useState(namespace)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(namespace.trim()), TYPING_MS)
    return () => clearTimeout(timer)
  }, [namespace])
  const [access, setAccess] = useState<NodeAccess>("read")
  const [suffix, setSuffix] = useState(() => nameSuffix())
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState("")
  // Whether this screen is still shown when the response arrives.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  // A Node has no namespace, so asks as a Pod in the destination namespace.
  const allowed = useDetailAccess(
    {
      ...context,
      target: { kind: POD_KIND, namespace: settled, name: "" },
      tab: "overview",
      visible: isNode && shown && settled !== "",
    },
    {
      memory: input.ownAccess,
      version: input.version,
      needs: NODE_SHELL_NEEDS,
    },
  )
  const send = heldRefusals(refusals, reconnects)
  const labels = useRead(
    isNode && settled !== ""
      ? () =>
          send(`get namespace ${settled}`, () =>
            api.readObject(
              connectionId,
              { kind: NAMESPACE_KIND, namespace: null, name: settled },
              ["metadata/labels"],
            ),
          )
      : null,
    {
      key: `${connectionId}/${settled}`,
      every: "open",
      active: shown,
      reloads: reconnects,
    },
  )
  // If everything cannot be read, reads only the known namespaces.
  const known = [
    ...new Set([input.namespace, ...input.namespaces, settled].filter(Boolean)),
  ]
  const others = useRead(
    isNode && shown
      ? async () => {
          const read = (namespace?: string) =>
            send(
              namespace === undefined
                ? "list pods in all namespaces"
                : listOf(POD_KIND, namespace),
              () =>
                api.readObjects(connectionId, POD_KIND, {
                  namespace,
                  labelSelector: `${TEMPORARY_LABEL}=node-shell`,
                  fieldSelector: `spec.nodeName=${target.name}`,
                  fields: ["metadata/uid", "metadata/deletionTimestamp"],
                }),
            )
          const all = await read()
          if (all.kind === "read")
            return { ...all, rows: all.table.rows, note: "" }
          if (all.code !== 403) return all
          const parts = await Promise.all(known.map(read))
          const names = known.filter((_, at) => parts[at].kind === "read")
          if (names.length === 0) return all
          return {
            kind: "read" as const,
            readAt: Date.now(),
            rows: parts.flatMap((part) =>
              part.kind === "read" ? part.table.rows : [],
            ),
            note: `You are not allowed to list pods in all namespaces, so only ${names.join(", ")} ${names.length === 1 ? "was" : "were"} checked for shell pods left on this node.`,
          }
        }
      : null,
    {
      key: `${connectionId}/${target.name}`,
      every: "open",
      active: shown,
      reloads: reconnects,
    },
  )
  if (!isNode) return null

  const name = nodeShellName(target.name, suffix)
  const defaultImage = input.images[0] ?? DEFAULT_DEBUG_IMAGE
  const place = namespace.trim()
  const manifest = nodeShellPod({
    node: target.name,
    name,
    namespace: place,
    image: input.image.trim() || defaultImage,
    access,
    version: input.version,
  })
  const lock = input.lockOf(place)
  const blocked = lost
    ? "This node was deleted or created again."
    : object === null
      ? "The node has not been read yet."
      : (nodeShellProblem(object) ??
        (place === ""
          ? "Choose a namespace for the pod."
          : creating
            ? "Creating the pod…"
            : // Answers while typing belong to the previous namespace.
              place === settled
              ? allowed.denied(...NODE_SHELL_NEEDS)
              : null))
  const readLabels =
    place === settled && (labels.value !== null || labels.error !== "")

  const start = async () => {
    if (blocked || lock) return
    setError("")
    setCreating(true)
    const created = await temporaryPods.create(
      manifest,
      {
        purpose: "node-shell",
        origin: nodeOrigin(target.name),
        container: NODE_SHELL_CONTAINER,
      },
      () => mounted.current,
    )
    // A response after the pane is closed does not connect. The Pod name remains on the tab's row.
    if (!mounted.current) return
    setCreating(false)
    // The next one cannot be created with the same name.
    setSuffix(nameSuffix())
    if ("error" in created) {
      setError(created.error)
      return
    }
    input.onConnect({
      namespace: place,
      name,
      container: NODE_SHELL_CONTAINER,
      uid: created.uid,
    })
  }

  // Objects deleted after reading remain in the list until re-read.
  const own = new Set([
    ...temporaryPods.pods.map(({ uid }) => uid),
    ...temporaryPods.removed,
  ])
  return {
    question: changeQuestion({
      action: "Create",
      kind: "pod",
      name,
      namespace: place,
      connection: input.connectionName,
    }),
    image: input.image,
    defaultImage,
    images: input.images,
    onImageChange: input.onImageChange,
    namespace,
    namespaces: known.filter((entry) => entry !== settled),
    onNamespaceChange: setNamespace,
    access,
    onAccessChange: setAccess,
    yaml: toYaml(manifest),
    notice: readLabels
      ? securityNotice({
          namespace: place,
          labels: record(record(labels.value?.object).metadata).labels,
          error: labels.value === null ? labels.error : "",
          spec: manifest.spec,
          subject: "node shell pod",
        })
      : {
          warning: false,
          text: place
            ? `Checking the Pod Security level of namespace ${place}…`
            : "",
        },
    lock,
    blocked,
    accessNote:
      place === settled ? allowed.createNote(...NODE_SHELL_NEEDS) : "",
    refreshAccess: allowed.refresh,
    creating,
    error,
    onStart: () => void start(),
    others: {
      pods: (others.value?.rows ?? [])
        .filter(
          (row) =>
            left(row) &&
            !own.has(text(record(record(row.object).metadata).uid)),
        )
        .map(({ namespace, name }) => ({ namespace: namespace ?? "", name })),
      note: others.error
        ? `Could not check for shell pods left on this node: ${others.error}`
        : (others.value?.note ?? ""),
      reading: others.loading && !others.value && !others.error,
    },
  }
}
