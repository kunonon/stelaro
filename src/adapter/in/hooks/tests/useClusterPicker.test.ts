import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useNamedPicker } from "@/adapter/in/hooks/tests/named-picker"
import type { useClusterPicker } from "@/adapter/in/hooks/useClusterPicker"
import type { AutoConnect } from "@/adapter/in/hooks/useSession"
import type {
  ClusterConnection,
  ClusterContext,
  ContextList,
  KubeconfigSource,
} from "@/domain/cluster"
import { ConnectFailed, connectFailureOf } from "@/domain/connect-failure"
import type {
  AttemptOptions,
  ConnectOutcome,
  ConnectProof,
  Reachability,
} from "@/port/cluster-api"

afterEach(cleanup)

const context = (name: string, current = false): ClusterContext => ({
  name,
  server: `https://${name}.example.com`,
  current,
  command: null,
})

const list = (
  contexts: ClusterContext[],
  missing: string | null = null,
  skipped: string[] = [],
): ContextList => ({ contexts, missing, skipped })

const CONNECTION: ClusterConnection = {
  id: "c1",
  context: "prod",
  server: "https://prod.example.com",
}

// The connected result returned by the port's connect
const outcomeOf = (connection: ClusterConnection): ConnectOutcome => ({
  kind: "connected",
  connection,
})

// A queue that runs requested automatic connections without making them wait
const NOW: AutoConnect = { enqueue: (run) => void run() }

// A fake port whose returned candidates can be set per source.
// The cluster port (api) and OS port (desktop) are swapped separately, following the hook's
// arguments.
function fakeApi(
  overrides: Partial<Parameters<typeof useClusterPicker>[0]> = {},
  desktopOverrides: Partial<Parameters<typeof useClusterPicker>[1]> = {},
) {
  const loaded: KubeconfigSource[] = []
  const disconnected: string[] = []
  const api = {
    listContexts: async (source: KubeconfigSource) => {
      loaded.push(source)
      return list(
        source.kind === "default"
          ? [context("dev"), context("prod", true)]
          : [context("pasted")],
      )
    },
    connect: async (): Promise<ConnectOutcome> => outcomeOf(CONNECTION),
    listFolderContexts: async (): Promise<never> => {
      throw new Error("does not read the folder")
    },
    listAwsProfiles: async () => ["dev", "ops"],
    waitUntilReachable: async (): Promise<Reachability> => ({
      kind: "reached",
    }),
    listRestoredContexts: async (): Promise<never> => {
      throw new Error(
        "a screen not restoring from the last launch does not use the seal-verifying load",
      )
    },
    disconnect: async (id: string) => {
      disconnected.push(id)
    },
    ...overrides,
  }
  const desktop = {
    pickKubeconfigFolder: async (): Promise<string | null> => null,
    pickKubeconfigFile: async (): Promise<string | null> =>
      "/home/me/kubeconfig.yaml",
    ...desktopOverrides,
  }
  return { api, desktop, loaded, disconnected }
}

// A fake port that returns the listContexts result when the test decides
function pendingContexts() {
  const pending: {
    source: KubeconfigSource
    resolve: (found: ClusterContext[]) => void
  }[] = []
  const listContexts = (source: KubeconfigSource) =>
    new Promise<ContextList>((resolve) =>
      pending.push({ source, resolve: (found) => resolve(list(found)) }),
    )
  return { pending, listContexts }
}

const names = (contexts: ClusterContext[]) =>
  contexts.map((entry) => entry.name)

it("first reads the default path and selects the current-context", async () => {
  const { api, desktop, loaded } = fakeApi()
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )

  expect(result.current.loading).toBe(true)
  await waitFor(() => expect(result.current.loading).toBe(false))

  expect(loaded).toEqual([{ kind: "default" }])
  expect(result.current.contexts.map((entry) => entry.name)).toEqual([
    "dev",
    "prod",
  ])
  expect(result.current.selected).toBe("prod")
})

it("returns the searched location when the default path has no file, unlike 0 contexts; a source change clears it", async () => {
  const found = [list([], "/home/me/.kube/config"), list([])]
  const { api, desktop } = fakeApi({
    listContexts: async (source: KubeconfigSource) =>
      source.kind === "default"
        ? (found.shift() ?? list([]))
        : list([context("pasted")]),
  })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.missing).toBe("/home/me/.kube/config")
  expect(result.current.contexts).toEqual([])

  // Do not leave the location searched for the previous source in another source's guidance
  act(() => result.current.changeMode("file"))
  expect(result.current.missing).toBeNull()

  // If the file exists but has 0 contexts, do not return the searched location
  act(() => result.current.changeMode("default"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.missing).toBeNull()
  expect(result.current.contexts).toEqual([])
})

it("returns paths skipped from KUBECONFIG and clears them when the source changes", async () => {
  const found = [list([context("dev", true)], null, ["/home/me/.kube/typo"])]
  const { api, desktop } = fakeApi({
    listContexts: async (source: KubeconfigSource) => {
      if (source.kind !== "default") return list([context("pasted")])
      const next = found.shift()
      if (!next) throw "failed to parse kubeconfig"
      return next
    },
  })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(result.current.skipped).toEqual(["/home/me/.kube/typo"])

  // Do not leave paths skipped for the previous source in another source's guidance
  act(() => result.current.changeMode("file"))
  expect(result.current.skipped).toEqual([])

  act(() => result.current.changeMode("default"))
  await waitFor(() =>
    expect(result.current.error).toBe("Failed to parse kubeconfig"),
  )
  expect(result.current.skipped).toEqual([])
})

it("choosing a file re-reads from its path, and choosing none does nothing", async () => {
  const paths: (string | null)[] = [null, "/home/me/kubeconfig.yaml"]
  const { api, desktop, loaded } = fakeApi(
    {},
    { pickKubeconfigFile: async () => paths.shift() ?? null },
  )
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => result.current.changeMode("file"))
  // Switching sources does not keep the previous source's candidates
  expect(result.current.contexts).toEqual([])
  expect(result.current.selected).toBe("")

  await act(() => result.current.pickFile())
  expect(result.current.path).toBe("")

  await act(() => result.current.pickFile())
  await waitFor(() => expect(result.current.selected).toBe("pasted"))
  expect(result.current.path).toBe("/home/me/kubeconfig.yaml")
  expect(loaded[loaded.length - 1]).toEqual({
    kind: "file",
    path: "/home/me/kubeconfig.yaml",
  })
})

it("when the pasted body cannot be read, empties the candidates and shows why", async () => {
  const { api, desktop } = fakeApi({
    listContexts: async (source: KubeconfigSource) => {
      if (source.kind === "text") throw "failed to parse kubeconfig"
      return list([context("dev", true)])
    },
  })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.selected).toBe("dev"))

  act(() => result.current.changeMode("text"))
  act(() => result.current.loadText("not a kubeconfig"))

  await waitFor(() =>
    expect(result.current.error).toBe("Failed to parse kubeconfig"),
  )
  expect(result.current.contexts).toEqual([])
  expect(result.current.selected).toBe("")
})

it("connects the selection with the source it was loaded from, passing the shown digest and no readonly", async () => {
  const connects: [KubeconfigSource, string, ConnectProof][] = []
  const done: ClusterConnection[] = []
  const { api, desktop } = fakeApi({
    listContexts: async () =>
      list([
        {
          ...context("pasted"),
          command: "cloud-auth get-token --client-secret ***",
          definitionDigest: "4567cdef",
        },
      ]),
    connect: async (source, name, proof) => {
      connects.push([source, name, proof])
      return outcomeOf(CONNECTION)
    },
  })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      (entry) => done.push(entry),
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => result.current.changeMode("text"))
  act(() => result.current.loadText("apiVersion: v1"))
  await waitFor(() => expect(result.current.selected).toBe("pasted"))
  await act(() => result.current.connect())

  expect(connects).toEqual([
    [
      { kind: "text", text: "apiVersion: v1" },
      "pasted",
      // Sends the digest of the whole connection definition, not masked strings or the API server.
      // Rust compares it with the re-read value.
      { kind: "shown", definitionDigest: "4567cdef" },
    ],
  ])
  expect(done).toEqual([CONNECTION])
})

it("on manual connect after a kubeconfig change, re-reads, shows why and keeps the context selected", async () => {
  const connects: ConnectProof[] = []
  const done: ClusterConnection[] = []
  let version = 1
  const { api, desktop, loaded } = fakeApi({
    // On every read, the candidate's digest becomes that of the current kubeconfig
    listContexts: async (source: KubeconfigSource) => {
      loaded.push(source)
      return list([
        { ...context("dev"), definitionDigest: `dev-${version}` },
        { ...context("prod", true), definitionDigest: `prod-${version}` },
      ])
    },
    connect: async (_source, _context, proof): Promise<ConnectOutcome> => {
      connects.push(proof)
      // Rust compares with the value rebuilt from the re-read kubeconfig
      return proof.kind === "shown" &&
        proof.definitionDigest === `dev-${version}`
        ? outcomeOf(CONNECTION)
        : { kind: "changed" }
    },
  })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      (entry) => done.push(entry),
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))
  act(() => result.current.select("dev"))

  // After the candidates were read, the kubeconfig's proxy-url and so on were rewritten
  version = 2
  await act(() => result.current.connect())

  await waitFor(() =>
    expect(result.current.error).toBe(
      '"dev" changed in the kubeconfig after it was loaded, so nothing was run. The contexts were loaded again. Check the cluster and its credentials, then connect.',
    ),
  )
  expect(loaded).toHaveLength(2)
  expect(result.current.selected).toBe("dev")
  expect(result.current.connecting).toBe(false)
  expect(result.current.restoreNotice).toBe("")
  expect(done).toEqual([])

  // With the re-read candidates, pressing again connects
  await act(() => result.current.connect())
  expect(connects).toEqual([
    { kind: "shown", definitionDigest: "dev-1" },
    { kind: "shown", definitionDigest: "dev-2" },
  ])
  expect(done).toEqual([CONNECTION])
})

it("when connecting fails, shows why and stays on the picker", async () => {
  const connected: ClusterConnection[] = []
  const { api, desktop } = fakeApi({
    connect: async (): Promise<ConnectOutcome> => {
      throw "connection refused"
    },
  })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      (entry) => connected.push(entry),
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  await act(() => result.current.connect())

  expect(result.current.error).toBe("Connection refused")
  expect(result.current.connecting).toBe(false)
  expect(connected).toEqual([])
})

it("when the tab is closed mid-connect, disconnects the resulting connection", async () => {
  let finish: (connection: ClusterConnection) => void = () => {}
  const connected: ClusterConnection[] = []
  const { api, desktop, disconnected } = fakeApi({
    connect: () =>
      new Promise<ConnectOutcome>((resolve) => {
        finish = (connection) => resolve(outcomeOf(connection))
      }),
  })
  const { result, unmount } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      (entry) => connected.push(entry),
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => void result.current.connect())
  unmount()
  await act(async () => finish(CONNECTION))

  expect(disconnected).toEqual(["c1"])
  expect(connected).toEqual([])
})

it("reselecting the source in the same mode drops old candidates and does not connect until new ones arrive", async () => {
  const { pending, listContexts } = pendingContexts()
  const paths = ["/home/me/a.yaml", "/home/me/b.yaml"]
  const connects: string[] = []
  const { api, desktop } = fakeApi(
    {
      listContexts,
      connect: async (_source: KubeconfigSource, name: string) => {
        connects.push(name)
        return outcomeOf(CONNECTION)
      },
    },
    { pickKubeconfigFile: async () => paths.shift() ?? null },
  )
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )

  act(() => result.current.changeMode("file"))
  await act(() => result.current.pickFile())
  await act(async () => pending[1].resolve([context("a")]))
  expect(result.current.selected).toBe("a")

  await act(() => result.current.pickFile())
  expect(result.current.contexts).toEqual([])
  expect(result.current.selected).toBe("")
  expect(result.current.loading).toBe(true)
  // Selecting a previous candidate's name during loading does not connect
  act(() => result.current.select("a"))
  await act(() => result.current.connect())

  // The same when re-loading the pasted body with Load
  act(() => result.current.changeMode("text"))
  act(() => result.current.loadText("first"))
  await act(async () => pending[3].resolve([context("first")]))
  expect(result.current.selected).toBe("first")
  act(() => result.current.loadText("second"))
  expect(result.current.contexts).toEqual([])
  expect(result.current.selected).toBe("")
  await act(() => result.current.connect())

  expect(connects).toEqual([])
})

it("a previous load's result arriving after switching sources does not overwrite the candidates", async () => {
  const { pending, listContexts } = pendingContexts()
  const { api, desktop } = fakeApi({ listContexts })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )

  act(() => result.current.changeMode("file"))
  await act(() => result.current.pickFile())
  expect(pending.map((entry) => entry.source.kind)).toEqual(["default", "file"])

  await act(async () => pending[0].resolve([context("dev", true)]))
  expect(result.current.contexts).toEqual([])
  expect(result.current.loading).toBe(true)

  await act(async () => pending[1].resolve([context("from-file")]))
  expect(names(result.current.contexts)).toEqual(["from-file"])
  expect(result.current.loading).toBe(false)
})

it("pressing the current mode again keeps the chosen file and candidates; the default path is re-read", async () => {
  const { api, desktop, loaded } = fakeApi()
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => result.current.changeMode("default"))
  await waitFor(() => expect(result.current.loading).toBe(false))
  expect(loaded).toEqual([{ kind: "default" }, { kind: "default" }])

  act(() => result.current.changeMode("file"))
  await act(() => result.current.pickFile())
  await waitFor(() => expect(result.current.selected).toBe("pasted"))
  act(() => result.current.changeMode("file"))

  expect(result.current.path).toBe("/home/me/kubeconfig.yaml")
  expect(names(result.current.contexts)).toEqual(["pasted"])
  expect(result.current.selected).toBe("pasted")
})

it("shows why when the file dialog cannot be opened", async () => {
  const { api, desktop } = fakeApi(
    {},
    {
      pickKubeconfigFile: async (): Promise<string | null> => {
        throw "dialog unavailable"
      },
    },
  )
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => result.current.changeMode("file"))
  await act(() => result.current.pickFile())

  expect(result.current.error).toBe("Dialog unavailable")
})

it("trying to connect again while connecting calls the port only once", async () => {
  let finish: (connection: ClusterConnection) => void = () => {}
  let calls = 0
  const { api, desktop } = fakeApi({
    connect: () => {
      calls += 1
      return new Promise<ConnectOutcome>((resolve) => {
        finish = (connection) => resolve(outcomeOf(connection))
      })
    },
  })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => void result.current.connect())
  act(() => void result.current.connect())
  await act(async () => finish(CONNECTION))

  expect(calls).toBe(1)
})

// A fake port that returns connection results in call order, when the test decides
function pendingConnects() {
  const pending: {
    resolve: (connection: ClusterConnection) => void
    reject: (cause: unknown) => void
  }[] = []
  const connect = () =>
    new Promise<ConnectOutcome>((resolve, reject) =>
      pending.push({
        resolve: (connection) => resolve(outcomeOf(connection)),
        reject,
      }),
    )
  return { pending, connect }
}

it("cancelling a connection returns to the picker and disconnects if it connects later", async () => {
  const { pending, connect } = pendingConnects()
  const connected: ClusterConnection[] = []
  const { api, desktop, disconnected } = fakeApi({ connect })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      (entry) => connected.push(entry),
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => void result.current.connect())
  expect(result.current.connecting).toBe(true)
  act(() => result.current.cancel())
  expect(result.current.connecting).toBe(false)

  await act(async () => pending[0].resolve(CONNECTION))
  expect(disconnected).toEqual(["c1"])
  expect(connected).toEqual([])
  expect(result.current.connecting).toBe(false)
  expect(result.current.error).toBe("")
})

it("connecting again after cancel disconnects the old attempt's success without overwriting the new one", async () => {
  const { pending, connect } = pendingConnects()
  const connected: ClusterConnection[] = []
  const { api, desktop, disconnected } = fakeApi({ connect })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      (entry) => connected.push(entry),
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => void result.current.connect())
  act(() => result.current.cancel())
  act(() => void result.current.connect())
  expect(pending).toHaveLength(2)

  // Even if the previous attempt finishes later, the new attempt stays waiting
  await act(async () => pending[0].resolve({ ...CONNECTION, id: "old" }))
  expect(disconnected).toEqual(["old"])
  expect(connected).toEqual([])
  expect(result.current.connecting).toBe(true)

  await act(async () => pending[1].resolve({ ...CONNECTION, id: "new" }))
  expect(connected).toEqual([{ ...CONNECTION, id: "new" }])
  expect(disconnected).toEqual(["old"])
})

it("connecting again after cancel shows no reason for the old attempt's failure and does not stop the new one", async () => {
  const { pending, connect } = pendingConnects()
  const { api, desktop } = fakeApi({ connect })
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      NOW,
    ),
  )
  await waitFor(() => expect(result.current.loading).toBe(false))

  act(() => void result.current.connect())
  act(() => result.current.cancel())
  act(() => void result.current.connect())

  await act(async () => pending[0].reject("exec plugin failed"))
  expect(result.current.error).toBe("")
  expect(result.current.connecting).toBe(true)
})

const REFUSED = new ConnectFailed({
  ...connectFailureOf("could not connect"),
  stage: "tcp",
  cause: { kind: "refused" },
  retryWhenReachable: true,
})
const COMMAND_FAILED = new ConnectFailed({
  ...connectFailureOf("auth exec command failed"),
  stage: "authCommand",
  cause: { kind: "commandFailed" },
  output: "no route",
})

// A fake port that finishes the wait-for-reachability request when the test decides
function pendingWaits() {
  const waits: {
    context: string
    proof: ConnectProof
    once: boolean
    signal?: AbortSignal
    resolve: (kind: Reachability["kind"]) => void
  }[] = []
  const waitUntilReachable = (
    _source: KubeconfigSource,
    name: string,
    proof: ConnectProof,
    options: { once: boolean; signal?: AbortSignal },
  ) =>
    new Promise<Reachability>((resolve) =>
      waits.push({
        context: name,
        proof,
        ...options,
        resolve: (kind) => resolve({ kind }),
      }),
    )
  return { waits, waitUntilReachable }
}

// A connect that returns the given failures first and then connects
function failing(...failures: unknown[]) {
  const calls: [string, ConnectProof, AttemptOptions | undefined][] = []
  const connect = async (
    _source: KubeconfigSource,
    name: string,
    proof: ConnectProof,
    options?: AttemptOptions,
  ): Promise<ConnectOutcome> => {
    calls.push([name, proof, options])
    if (failures.length > 0) throw failures.shift()
    return outcomeOf(CONNECTION)
  }
  return { calls, connect }
}

async function renderReady(
  overrides: Parameters<typeof fakeApi>[0],
  autoConnect: AutoConnect = NOW,
) {
  const connected: ClusterConnection[] = []
  const { api, desktop } = fakeApi({
    listContexts: async () =>
      list([
        { ...context("prod", true), definitionDigest: "digest-prod" },
        { ...context("dev"), definitionDigest: "digest-dev" },
      ]),
    ...overrides,
  })
  const rendered = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      (entry) => connected.push(entry),
      () => {},
      autoConnect,
    ),
  )
  await waitFor(() => expect(rendered.result.current.loading).toBe(false))
  return { ...rendered, connected }
}

it("even a new tab waits for reachability, then connects in queue order with the same digest", async () => {
  const { waits, waitUntilReachable } = pendingWaits()
  const { calls, connect } = failing(REFUSED)
  const runs: (() => Promise<void>)[] = []
  const { result, connected } = await renderReady(
    { connect, waitUntilReachable },
    { enqueue: (run) => runs.push(run) },
  )
  await act(() => result.current.connect())
  expect(result.current.failure?.stage).toBe("tcp")
  expect(result.current.canWait).toBe(true)
  // The stage is known, so no checking request is sent
  expect(waits).toEqual([])

  act(() => void result.current.connectWhenReachable())
  expect(result.current.waiting).toBe(true)
  expect(waits[0]).toMatchObject({
    context: "prod",
    proof: { kind: "shown", definitionDigest: "digest-prod" },
    once: false,
  })
  await act(async () => waits[0].resolve("reached"))
  // Until its turn in the queue, shows it is waiting without connecting
  expect(result.current.waiting).toBe(true)
  expect(calls).toHaveLength(1)
  await act(() => runs[0]())
  expect(calls[1].slice(0, 2)).toEqual([
    "prod",
    { kind: "shown", definitionDigest: "digest-prod" },
  ])
  expect(connected).toEqual([CONNECTION])
})

it("cancel, another context, another source or closing the tab while waiting stops it without connecting", async () => {
  type Picker = Awaited<ReturnType<typeof renderReady>>
  const stops: ((picker: Picker) => void)[] = [
    ({ result }) => result.current.cancel(),
    ({ result }) => result.current.select("dev"),
    ({ result }) => result.current.changeMode("text"),
    ({ unmount }) => unmount(),
  ]
  for (const stop of stops) {
    const { waits, waitUntilReachable } = pendingWaits()
    const { calls, connect } = failing(REFUSED)
    const picker = await renderReady({ connect, waitUntilReachable })
    await act(() => picker.result.current.connect())
    act(() => void picker.result.current.connectWhenReachable())
    act(() => stop(picker))
    expect(waits[0].signal?.aborted).toBe(true)
    await act(async () => waits[0].resolve("reached"))
    expect(calls).toHaveLength(1)
    cleanup()
  }
})

it("selecting another context clears the previous context's failure and wait button", async () => {
  const { connect } = failing(REFUSED)
  const { result } = await renderReady({ connect })
  await act(() => result.current.connect())
  act(() => result.current.select("dev"))
  expect(result.current.failure).toBeNull()
  expect(result.current.canWait).toBe(false)
})

it("when the auth command fails, checks once and allows waiting only if unreachable", async () => {
  for (const [kind, canWait] of [
    ["unreached", true],
    ["reached", false],
  ] as const) {
    const { waits, waitUntilReachable } = pendingWaits()
    const { connect } = failing(COMMAND_FAILED)
    const { result } = await renderReady({ connect, waitUntilReachable })
    await act(() => result.current.connect())
    // While checking, the failure is shown and the next operation is accepted
    expect(result.current.failure?.output).toBe("no route")
    expect(result.current.connecting).toBe(false)
    expect(result.current.canWait).toBe(false)
    expect(waits.map(({ once }) => once)).toEqual([true])
    await act(async () => waits[0].resolve(kind))
    expect(result.current.canWait).toBe(canWait)
    cleanup()
  }
})

it("if the kubeconfig changed before waiting, re-reads the candidates without connecting", async () => {
  const { waits, waitUntilReachable } = pendingWaits()
  const { calls, connect } = failing(REFUSED)
  const { result } = await renderReady({ connect, waitUntilReachable })
  await act(() => result.current.connect())
  act(() => void result.current.connectWhenReachable())
  await act(async () => waits[0].resolve("changed"))
  await waitFor(() =>
    expect(result.current.error).toMatch(/^"prod" changed in the kubeconfig/),
  )
  expect(result.current.waiting).toBe(false)
  expect(calls).toHaveLength(1)
})

it("appends auth command output in arrival order, and cancelling ends the command", async () => {
  let options: AttemptOptions | undefined
  const connect = (
    ...args: [KubeconfigSource, string, ConnectProof, AttemptOptions?]
  ) => {
    options = args[3]
    return new Promise<ConnectOutcome>(() => {})
  }
  const { result } = await renderReady({ connect })
  act(() => void result.current.connect())
  act(() => options?.onOutput?.("open https://login.example.com\n"))
  act(() => options?.onOutput?.("code ABCD\n"))
  expect(result.current.output.text).toBe(
    "open https://login.example.com\ncode ABCD\n",
  )
  act(() => result.current.cancel())
  expect(options?.signal?.aborted).toBe(true)
  expect(result.current.output.text).toBe("")
  // What arrives after cancellation is not shown
  act(() => options?.onOutput?.("late"))
  expect(result.current.output.text).toBe("")
})
