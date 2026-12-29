import { use, useEffect, useMemo, useRef, useState } from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { runsLocally } from "@/adapter/in/hooks/run-locally-actions"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import type { ForwardAttempt } from "@/adapter/in/hooks/usePortForwards"
import { useRead } from "@/adapter/in/hooks/useRead"
import { readOthers, readSecrets } from "@/adapter/in/hooks/useReferences"
import { ForwardPlacesContext } from "@/adapter/in/hooks/useSavedForwards"
import { decodeBase64, readText } from "@/domain/base64"
import { resolvedEnvironmentOf } from "@/domain/environment"
import { errorText } from "@/domain/error-text"
import { record } from "@/domain/json"
import { defaultContainerOf, pickContainer } from "@/domain/overview"
import {
  defaultLocalPort,
  type ForwardRequest,
  forwardTargetOf,
  sameForward,
} from "@/domain/port-forward"
import { cappedNote } from "@/domain/read-note"
import {
  type Check,
  REFERENCE_KINDS,
  referenceKey,
  referencesOf,
} from "@/domain/references"
import { SERVICE_KIND } from "@/domain/resource"
import {
  envFileOf,
  type LocalService,
  type LocalVariable,
  localServiceOf,
  type NeededForward,
  runLocally,
  type ServiceCheck,
  serviceId,
  servicesToRead,
} from "@/domain/run-locally"

// Limit on the number of Services in other namespaces to check. Read one by one, so not many are
// checked.
const SERVICE_LIMIT = 20
const SERVICE_FIELDS = [
  "metadata/name",
  "spec/type",
  "spec/selector",
  "spec/ports",
]

export interface LocalForwardLine extends NeededForward, ForwardAttempt {
  key: string
  onForward: () => void
}

export interface LocalVariableLine extends LocalVariable {
  // Whether Secret values are being read.
  reading: boolean
  // Reason Secret values or key names could not be read. Empty if none.
  error: string
  // Reads only this variable's Secret value. Absent unless the variable comes from a Secret.
  onReveal?: () => void
  // Reads only the Secret's key names.
  onListKeys?: () => void
}

export interface RunLocallyWork extends DetailWorkFrame {
  // The workload's namespace.
  namespace: string
  containers: readonly { name: string; role: string }[]
  container: string
  onContainerChange: (name: string) => void
  variables: LocalVariableLine[]
  forwards: LocalForwardLine[]
  // Starts all the passed rows.
  onForwardAll: (forwards: readonly LocalForwardLine[]) => void
  // Reason there are variables that could not be verified as pointing to a Service. Empty if none.
  unchecked: string
  // Text to copy.
  file: { text: string; ambiguous: string[] }
  // Sentence saying only part of the Service list could be read. Empty if none.
  note: string
  error: string
  loading: boolean
  onReadAgain: () => void
}

const NONE: Record<string, never> = {}
// Result of reading the Secret. null while reading.
type Reading = { error: string } | null

// Work screen for building environment variables to run a workload locally. Reads the referenced
// ConfigMaps and Services only once when opened. Secret values are read only for variables where
// Reveal was pressed, and are held until this screen is closed.
export function useRunLocallyWork(
  context: DetailWorkContext,
  open: boolean,
): RunLocallyWork | null {
  const { api, connectionId, target, object, reconnects, active } = context
  const { portForwards } = context
  const namespace = target.namespace ?? ""
  const { places } = use(ForwardPlacesContext)
  const [pinned, setPinned] = useState({ name: "", chosen: false })
  // Values per "Secret name/key".
  const [revealed, setRevealed] = useState<Record<string, string>>(NONE)
  const [listed, setListed] = useState<Record<string, Check>>(NONE)
  // Read state per variable. The key is the same as revealed or listed.
  const [readings, setReadings] = useState<Record<string, Reading>>(NONE)
  // Marker for one opening. Compared so that responses arriving after close do not enter the next
  // opened screen.
  const session = useRef({})

  const discard = () => {
    session.current = {}
    setPinned({ name: "", chosen: false })
    setRevealed(NONE)
    setListed(NONE)
    setReadings(NONE)
  }
  // Once closed, secret values are not kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: discards only when closed
  useEffect(() => (open ? discard : undefined), [open])

  const read = useRead(
    open
      ? async () => {
          const [checks, listing] = await Promise.all([
            readOthers(
              api,
              sendAlways,
              connectionId,
              namespace,
              // Only ConfigMaps used for environment variables.
              [
                ...new Map(
                  referencesOf(object)
                    .filter(
                      ({ kind, delivery }) =>
                        kind === "ConfigMap" && delivery === "env",
                    )
                    .map((use) => [referenceKey(use), use]),
                ).values(),
              ],
            ),
            sendAlways("", () =>
              api.readObjects(connectionId, SERVICE_KIND, {
                namespace,
                fields: SERVICE_FIELDS,
              }),
            ),
          ])
          // Secrets are not read, so the values determined here contain no secrets.
          const wanted = servicesToRead(
            resolvedEnvironmentOf(
              object,
              (reference) =>
                checks[referenceKey(reference)] ?? { state: "unchecked" },
              () => undefined,
            ).flatMap(({ rows }) => rows),
            namespace,
          )
          const others = await settleLimited(
            wanted.slice(0, SERVICE_LIMIT).map((service) => async () => {
              const outcome = await sendAlways("", () =>
                api.readObject(
                  connectionId,
                  { ...service, kind: SERVICE_KIND },
                  SERVICE_FIELDS,
                ),
              )
              return [
                serviceId(service),
                serviceCheck(outcome, service),
              ] as const
            }),
          )
          return {
            kind: "read" as const,
            readAt: Date.now(),
            checks,
            listing,
            others: new Map<string, ServiceCheck>([
              ...others.flatMap((result) =>
                result.status === "fulfilled" ? [result.value] : [],
              ),
              ...wanted
                .slice(SERVICE_LIMIT)
                .map((service): [string, ServiceCheck] => [
                  serviceId(service),
                  {
                    state: "unknown",
                    reason: `only the first ${SERVICE_LIMIT} Services in other namespaces are read`,
                  },
                ]),
            ]),
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, target]),
      every: "open",
      active,
      reloads: reconnects,
    },
  )
  const { value } = read

  // Service list of the current namespace.
  const own = useMemo(() => {
    const listing = value?.listing
    if (!listing || listing.kind === "refused") return null
    return {
      truncated: listing.table.truncated,
      services: new Map(
        listing.table.rows.map((row): [string, LocalService] => [
          row.name,
          localServiceOf(row.object, namespace),
        ]),
      ),
    }
  }, [value, namespace])

  if (!runsLocally(target.kind)) return null

  const containers = open
    ? resolvedEnvironmentOf(
        object,
        (reference) =>
          (reference.kind === "Secret"
            ? listed[reference.name]
            : value?.checks[referenceKey(reference)]) ?? {
            state: "unchecked",
          },
        (name, key) => revealed[`${name}/${key}`],
      )
    : []
  // init containers that finish first are placed at the back.
  const order = [
    ...containers.filter(({ role }) => role !== "init"),
    ...containers.filter(({ role }) => role === "init"),
  ]
  const container = pickContainer(
    order.map(({ name }) => name),
    pinned,
    defaultContainerOf(object),
  ).name
  const rows = order.find(({ name }) => name === container)?.rows ?? []

  // Forwards running in this cluster.
  const connectionIds = places.find((place) =>
    place.connectionIds.includes(connectionId),
  )?.connectionIds ?? [connectionId]
  const running = portForwards.forwards.filter((forward) =>
    connectionIds.includes(forward.connectionId),
  )
  const requestOf = (
    service: { namespace: string; name: string },
    port: number,
  ): Omit<ForwardRequest, "localPort"> => ({
    namespace: service.namespace,
    target: forwardTargetOf(SERVICE_KIND, service.name),
    port,
  })

  const made = runLocally(value ? rows : [], {
    namespace,
    check: (service, secret) => {
      if (service.namespace === namespace) {
        if (!own)
          return {
            state: "unknown",
            reason:
              value?.listing.kind === "refused"
                ? value.listing.error
                : "not read yet",
          }
        const found = own.services.get(service.name)
        if (found) return { state: "found", service: found }
        return own.truncated
          ? { state: "unknown", reason: "not all Services were read" }
          : { state: "missing" }
      }
      return (
        value?.others.get(serviceId(service)) ?? {
          state: "unknown",
          reason: secret
            ? "names from Secret values are not looked up in the cluster"
            : "this Service was not read",
        }
      )
    },
    localPortOf: (service, port) =>
      running.find((forward) => sameForward(forward, requestOf(service, port)))
        ?.localPort ?? null,
  })

  // Reads Secrets. Responses arriving after close are discarded.
  const ask = async (key: string, go: () => Promise<() => void>) => {
    const asked = session.current
    const settle = (reading?: Reading) =>
      setReadings(({ [key]: _, ...rest }) =>
        reading === undefined ? rest : { ...rest, [key]: reading },
      )
    settle(null)
    try {
      const keep = await go()
      if (session.current !== asked) return
      keep()
      settle()
    } catch (cause) {
      if (session.current === asked) settle({ error: errorText(cause) })
    }
  }
  const reveal = (name: string, key: string) =>
    ask(`${name}/${key}`, async () => {
      const secret = await api.getResource(connectionId, {
        kind: REFERENCE_KINDS.Secret,
        namespace,
        name,
      })
      const data = record(record(secret).data)
      if (typeof data[key] !== "string")
        throw `Secret/${name} has no key ${key}`
      const bytes = decodeBase64(data[key])
      const found = bytes && readText(bytes)
      if (found === null) throw "The value is not text"
      return () =>
        setRevealed((current) => ({ ...current, [`${name}/${key}`]: found }))
    })
  const listKeys = (name: string) =>
    ask(name, async () => {
      const reference = { kind: "Secret" as const, name }
      const checks = await readSecrets(api, connectionId, namespace, [
        reference,
      ])
      const check = checks[referenceKey(reference)]
      if (check.state === "unknown") throw check.reason
      return () => setListed((current) => ({ ...current, [name]: check }))
    })

  const forwards = made.forwards.map((forward): LocalForwardLine => {
    const request = requestOf(forward, forward.port)
    const key = JSON.stringify(["local", request])
    return {
      ...forward,
      key,
      ...portForwards.attemptOf(key),
      onForward: () =>
        void portForwards.start(key, connectionId, {
          ...request,
          localPort: defaultLocalPort(forward.port),
        }),
    }
  })

  return {
    title: "Run locally",
    dirty: false,
    discard,
    namespace,
    containers: order.map(({ name, role }) => ({ name, role })),
    container,
    onContainerChange: (name) => setPinned({ name, chosen: true }),
    variables: made.variables.map((variable) => {
      const { secretKey, unlisted } = variable
      const key = secretKey ? `${secretKey.name}/${secretKey.key}` : unlisted
      const reading = key === null ? undefined : readings[key]
      return {
        ...variable,
        reading: reading === null,
        error: reading?.error ?? "",
        onReveal:
          secretKey &&
          revealed[`${secretKey.name}/${secretKey.key}`] === undefined
            ? () => void reveal(secretKey.name, secretKey.key)
            : undefined,
        onListKeys: unlisted ? () => void listKeys(unlisted) : undefined,
      }
    }),
    forwards,
    // Starts all of them. For ports already in use and ports overlapping within the set, a free
    // port is chosen.
    onForwardAll: (lines) => {
      const used = new Set(
        portForwards.forwards.map(({ localPort }) => localPort),
      )
      for (const forward of lines) {
        const wanted = defaultLocalPort(forward.port)
        const localPort = wanted === null || used.has(wanted) ? null : wanted
        if (localPort !== null) used.add(localPort)
        void portForwards.start(forward.key, connectionId, {
          ...requestOf(forward, forward.port),
          localPort,
        })
      }
    },
    unchecked: made.unchecked,
    file: envFileOf(made.variables),
    note: own?.truncated ? cappedNote("Services") : "",
    error: read.error,
    loading: read.loading,
    onReadAgain: read.refresh,
  }
}

const serviceCheck = (
  outcome: Awaited<ReturnType<DetailWorkContext["api"]["readObject"]>>,
  { namespace }: { namespace: string },
): ServiceCheck =>
  outcome.kind === "read"
    ? { state: "found", service: localServiceOf(outcome.object, namespace) }
    : outcome.code === 404
      ? { state: "missing" }
      : { state: "unknown", reason: outcome.error }
