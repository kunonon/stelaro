// The body of a Pod that inspects a Node. Mounts the Node's / at /host and is placed on that Node.
import { record } from "@/domain/json"
import { isAtLeast, type ServerVersion } from "@/domain/server-version"
import {
  TEMPORARY_LABEL,
  TEMPORARY_POD_SECONDS,
  temporaryPodName,
  WAIT_COMMAND,
} from "@/domain/temporary-pod"

// Strength of access. Weakest first, with the first as the default. read only reads Node files,
// general is the same as the default of kubectl debug node, privileged is unrestricted.
export const NODE_ACCESS = ["read", "general", "privileged"] as const
export type NodeAccess = (typeof NODE_ACCESS)[number]

export const NODE_SHELL_CONTAINER = "shell"

// Node names can contain "." added by cloud providers.
export const nodeShellName = (node: string, suffix: string) =>
  temporaryPodName(node.replace(/\./g, "-"), "shell", suffix)

// Why it cannot be used on this Node. Null if it can.
export const nodeShellProblem = (node: unknown): string | null =>
  record(record(record(node).metadata).labels)["kubernetes.io/os"] === "windows"
    ? "This is a Windows node. The shell pod needs a Linux node."
    : null

export function nodeShellPod({
  node,
  name,
  namespace,
  image,
  access,
  version,
}: {
  node: string
  name: string
  namespace: string
  image: string
  access: NodeAccess
  version: ServerVersion | null
}): Record<string, unknown> {
  const reads = access === "read"
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name, namespace, labels: { [TEMPORARY_LABEL]: "node-shell" } },
    spec: {
      nodeName: node,
      activeDeadlineSeconds: TEMPORARY_POD_SECONDS,
      restartPolicy: "Never",
      automountServiceAccountToken: false,
      tolerations: [{ operator: "Exists" }],
      ...(!reads && { hostPID: true, hostNetwork: true, hostIPC: true }),
      containers: [
        {
          name: NODE_SHELL_CONTAINER,
          image,
          imagePullPolicy: "IfNotPresent",
          command: [...WAIT_COMMAND],
          ...(access === "privileged" && {
            securityContext: { privileged: true },
          }),
          volumeMounts: [
            {
              name: "host",
              mountPath: "/host",
              ...(reads && {
                readOnly: true,
                // Makes mounts nested under / read-only too. API servers before 1.30 do not know
                // this field and reject it.
                ...(isAtLeast(version, 30) && {
                  recursiveReadOnly: "IfPossible",
                }),
              }),
            },
          ],
        },
      ],
      volumes: [{ name: "host", hostPath: { path: "/" } }],
    },
  }
}
