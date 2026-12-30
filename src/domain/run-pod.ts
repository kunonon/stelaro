// The body of a temporary Pod (Run Temporary Pod). Holds a single YAML, which the fields read and
// rewrite.
import { isMap, isSeq, parseAllDocuments } from "yaml"
import { isRecord, list, record, text } from "@/domain/json"
import { YAML_OPTIONS } from "@/domain/manifest"
import {
  TEMPORARY_LABEL,
  TEMPORARY_POD_LIMIT_SECONDS,
  TEMPORARY_POD_SECONDS,
} from "@/domain/temporary-pod"
import { usesAnchors } from "@/domain/three-way"

export type EnvironmentKind = "ConfigMap" | "Secret"

// Sources of environment variables passed without reading values.
export interface EnvironmentSource {
  kind: EnvironmentKind
  name: string
}

export interface RunPodFields {
  image: string
  command: string[]
  serviceAccount: string
  environment: EnvironmentSource[]
}

const REFS = { ConfigMap: "configMapRef", Secret: "secretRef" } as const

export const runPodTemplate = ({
  name,
  namespace,
  image,
}: {
  name: string
  namespace: string
  image: string
}): Record<string, unknown> => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name, namespace, labels: { [TEMPORARY_LABEL]: "run" } },
  spec: {
    activeDeadlineSeconds: TEMPORARY_POD_SECONDS,
    restartPolicy: "Never",
    // The shell ignores TERM, so delete without waiting for the default 30 seconds.
    terminationGracePeriodSeconds: 1,
    containers: [
      {
        name: "shell",
        image,
        imagePullPolicy: "IfNotPresent",
        command: ["sh"],
        stdin: true,
        tty: true,
      },
    ],
  },
})

// The first container and its field values. The terminal connects to this container.
export function runPodFields(manifest: unknown): RunPodFields {
  const spec = record(record(manifest).spec)
  const container = record(list(spec.containers)[0])
  return {
    image: text(container.image),
    command: list(container.command).map(String),
    serviceAccount: text(spec.serviceAccountName),
    environment: list(container.envFrom)
      .filter(isRecord)
      .flatMap((source) =>
        (["ConfigMap", "Secret"] as const).flatMap((kind) => {
          const name = text(record(source[REFS[kind]]).name)
          return name ? [{ kind, name }] : []
        }),
      ),
  }
}

export const runPodContainer = (manifest: unknown): string =>
  text(record(list(record(record(manifest).spec).containers)[0]).name)

// Writes field values into the body. Other lines and comments remain.
export function editRunPod(
  source: string,
  change: Partial<RunPodFields>,
): { text: string } | { error: string } {
  const [document, ...rest] = parseAllDocuments(source, YAML_OPTIONS)
  if (
    !document ||
    rest.length > 0 ||
    document.errors.length > 0 ||
    !isMap(document.contents)
  )
    return { error: "Fix the errors in the manifest first." }
  if (usesAnchors(document))
    return {
      error: "This manifest uses YAML anchors. Change the value in the text.",
    }
  const first = ["spec", "containers", 0]
  const containers = document.getIn(["spec", "containers"])
  if (!isSeq(containers) || !isMap(containers.items[0]))
    return { error: "Write a container in the manifest first." }
  const put = (path: (string | number)[], value: unknown, empty: boolean) => {
    if (empty) document.deleteIn(path)
    else document.setIn(path, document.createNode(value))
  }
  const { image, command, serviceAccount, environment } = change
  // The image is required, so the field stays even when cleared.
  if (image !== undefined) put([...first, "image"], image, false)
  if (command) put([...first, "command"], command, command.length === 0)
  if (serviceAccount !== undefined)
    put(["spec", "serviceAccountName"], serviceAccount, serviceAccount === "")
  if (environment) {
    // Also keeps lines in forms the fields cannot show (such as prefix).
    const now = list(document.toJS().spec.containers[0].envFrom)
    const known = (source: unknown, { kind, name }: EnvironmentSource) =>
      record(record(source)[REFS[kind]]).name === name
    const before = runPodFields(document.toJS()).environment
    const kept = now.filter(
      (source) =>
        !before.some((entry) => known(source, entry)) ||
        environment.some((entry) => known(source, entry)),
    )
    const added = environment
      .filter((entry) => !now.some((source) => known(source, entry)))
      .map(({ kind, name }) => ({ [REFS[kind]]: { name } }))
    const next = [...kept, ...added]
    put([...first, "envFrom"], next, next.length === 0)
  }
  return { text: document.toString({ lineWidth: 0 }) }
}

// The text of the command field and the list of arguments. Arguments containing spaces are quoted.
// Line breaks outside quotes separate arguments too. An argument with both kinds of quotes is
// written as adjacent quoted parts, because there is no escape character. No shell-like expansion.
export const splitCommand = (written: string): string[] =>
  [...written.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"']+|["'])+/g)].map(([word]) =>
    word.replace(
      /"([^"]*)"|'([^']*)'/g,
      (_, double, single) => double ?? single,
    ),
  )
export const joinCommand = (command: readonly string[]): string =>
  command
    .map((word) =>
      word !== "" && !/[\s"']/.test(word)
        ? word
        : !word.includes('"')
          ? `"${word}"`
          : !word.includes("'")
            ? `'${word}'`
            : word.replace(/"+|[^"]+/g, (run) =>
                run.startsWith('"') ? `'${run}'` : `"${run}"`,
              ),
    )
    .join(" ")

// Why this body cannot be created as a temporary Pod. null if it can. Same rules as fn checked
// in Rust's temporary_pod.rs.
export function runPodProblem(manifest: unknown): string | null {
  const { apiVersion, kind, metadata, spec } = record(manifest)
  if (apiVersion !== "v1" || kind !== "Pod")
    return "The manifest must be a Pod (apiVersion v1)."
  const { name, namespace, labels } = record(metadata)
  if (!text(name)) return "Write metadata.name."
  if (!text(namespace)) return "Write metadata.namespace."
  if (record(labels)[TEMPORARY_LABEL] !== "run")
    return `Keep the label ${TEMPORARY_LABEL}: run. The app uses it to find the pod later.`
  const seconds = record(spec).activeDeadlineSeconds
  if (
    typeof seconds !== "number" ||
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > TEMPORARY_POD_LIMIT_SECONDS
  )
    return `Keep spec.activeDeadlineSeconds between 1 and ${TEMPORARY_POD_LIMIT_SECONDS} (24 hours), so the pod does not run forever if the app cannot delete it.`
  return null
}
