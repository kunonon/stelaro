import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { StrictMode } from "react"
import { afterEach, expect, it } from "vitest"
import { useNamedPicker } from "@/adapter/in/hooks/tests/named-picker"
import type { PickerRestore } from "@/adapter/in/hooks/useClusterPicker"
import type {
  ClusterConnection,
  ClusterContext,
  ContextList,
  KubeconfigSource,
} from "@/domain/cluster"
import { ConnectFailed, connectFailureOf } from "@/domain/connect-failure"
import type { ConnectionTarget } from "@/domain/tabs"
import type { ConnectOutcome, ConnectProof } from "@/port/cluster-api"

afterEach(cleanup)

const candidate = (
  name: string,
  fingerprint: string | null,
): ClusterContext => ({
  name,
  server: `https://${name}.example.com`,
  current: name === "dev",
  command: null,
  fingerprint,
})

const CONNECTION: ClusterConnection = {
  id: "c1",
  context: "prod",
  server: "https://prod.example.com",
}

// A fake queue that collects requested automatic connections and runs them when the test likes
function fakeQueue() {
  const runs: (() => Promise<void>)[] = []
  return {
    runs,
    autoConnect: { enqueue: (run: () => Promise<void>) => runs.push(run) },
  }
}

interface Connect {
  source: KubeconfigSource
  context: string
  proof: ConnectProof
}

const CONNECTED: ConnectOutcome = { kind: "connected", connection: CONNECTION }

// Renders the picker hook with the last launch's target
function renderRestored(
  target: ConnectionTarget,
  {
    found = {
      contexts: [candidate("dev", "fp-dev"), candidate("prod", "fp-prod")],
      missing: null,
      skipped: [],
      seal: "seal-prod",
    },
    listError = null,
    sealed = true,
    connect = async () => CONNECTED,
    strict = false,
  }: {
    found?: ContextList
    listError?: Error | null
    // Result of Rust verifying the saved seal
    sealed?: boolean
    connect?: () => Promise<ConnectOutcome>
    strict?: boolean
  } = {},
) {
  const loaded: KubeconfigSource[] = []
  // Sources read after verifying the seal, and the seal sent
  const unsealed: [KubeconfigSource, string][] = []
  const connects: Connect[] = []
  const connected: [ClusterConnection, ConnectionTarget][] = []
  const disconnected: string[] = []
  let forgotten = 0
  const queue = fakeQueue()
  const restore: PickerRestore = {
    target,
    forget: () => {
      forgotten += 1
    },
  }
  const api = {
    listContexts: async (source: KubeconfigSource) => {
      loaded.push(source)
      if (listError) throw listError
      return found
    },
    listRestoredContexts: async (source: KubeconfigSource, seal: string) => {
      unsealed.push([source, seal])
      if (listError) throw listError
      return sealed
        ? { kind: "listed" as const, list: found }
        : { kind: "unsealed" as const }
    },
    connect: async (
      source: KubeconfigSource,
      context: string,
      proof: ConnectProof,
    ) => {
      connects.push({ source, context, proof })
      return connect()
    },
    listFolderContexts: async (): Promise<never> => {
      throw new Error("does not read the folder")
    },
    listAwsProfiles: async () => ["dev", "ops"],
    waitUntilReachable: async () => ({ kind: "reached" as const }),
    disconnect: async (id: string) => {
      disconnected.push(id)
    },
  }
  const desktop = {
    pickKubeconfigFile: async () => "/home/me/other.yaml",
    pickKubeconfigFolder: async () => null,
  }
  const rendered = renderHook(
    () =>
      useNamedPicker(
        api,
        desktop,
        (connection, saved) => connected.push([connection, saved]),
        () => {},
        queue.autoConnect,
        restore,
      ),
    strict ? { wrapper: StrictMode } : undefined,
  )
  return {
    ...rendered,
    loaded,
    unsealed,
    forgotten: () => forgotten,
    connects,
    connected,
    disconnected,
    runs: queue.runs,
  }
}

const PROD_FILE: KubeconfigSource = {
  kind: "file",
  path: "/home/me/.kube/prod",
}

const PROD: ConnectionTarget = {
  source: { ...PROD_FILE, seal: "seal-prod" },
  context: "prod",
  fingerprint: "fp-prod",
  awsProfile: null,
}

const CHANGED_NOTICE =
  '"prod" changed in the kubeconfig since the last session, so it was not connected automatically. Check the cluster and its credentials, then connect.'

const UNSEALED_NOTICE =
  'The kubeconfig file of the last session could not be confirmed, so it was not read. Choose the file again to connect to "prod".'

it("when the digest matches, reads the restored file after verifying the seal and auto connects with it", async () => {
  const picker = renderRestored(PROD)
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  // The first load is from the restored file, not the default path. Rust verifies the seal.
  expect(picker.unsealed).toEqual([[PROD_FILE, "seal-prod"]])
  expect(picker.loaded).toEqual([])
  expect(picker.result.current.selected).toBe("prod")
  expect(picker.result.current.mode).toBe("file")
  expect(picker.result.current.restoreNotice).toBe("")
  expect(picker.connects).toEqual([])

  // The queue's turn comes after the candidates are redrawn
  await act(() => picker.runs[0]())
  expect(picker.connects).toEqual([
    {
      source: PROD_FILE,
      context: "prod",
      proof: { kind: "restored", fingerprint: "fp-prod" },
    },
  ])
  // Saves the digest and seal just read for the next launch
  expect(picker.connected).toEqual([[CONNECTION, PROD]])
})

it("when Rust reports a digest mismatch, shows why without connecting", async () => {
  const picker = renderRestored(PROD, {
    connect: async () => ({ kind: "changed" }),
  })
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  await act(() => picker.runs[0]())
  expect(picker.connects).toHaveLength(1)
  expect(picker.connected).toEqual([])
  expect(picker.result.current.restoreNotice).toBe(CHANGED_NOTICE)
  expect(picker.result.current.connecting).toBe(false)
  expect(picker.result.current.error).toBe("")
})

it("when the seal does not match, starts at the default path picker without reading the file and shows why", async () => {
  const picker = renderRestored(PROD, { sealed: false })
  await waitFor(() => expect(picker.loaded).toEqual([{ kind: "default" }]))
  await waitFor(() => expect(picker.result.current.loading).toBe(false))
  expect(picker.unsealed).toEqual([[PROD_FILE, "seal-prod"]])
  expect(picker.result.current.mode).toBe("default")
  expect(picker.result.current.path).toBe("")
  expect(picker.result.current.restoreNotice).toBe(UNSEALED_NOTICE)
  expect(picker.runs).toEqual([])
})

it("a tab of a file without a seal starts at the default path picker without reading and shows why", async () => {
  const picker = renderRestored({
    ...PROD,
    source: { ...PROD_FILE, seal: null },
  })
  await waitFor(() => expect(picker.result.current.loading).toBe(false))
  expect(picker.unsealed).toEqual([])
  expect(picker.loaded).toEqual([{ kind: "default" }])
  expect(picker.result.current.mode).toBe("default")
  expect(picker.result.current.restoreNotice).toBe(UNSEALED_NOTICE)
  expect(picker.runs).toEqual([])
})

it("requests auto connect only once even if StrictMode runs the effect twice", async () => {
  const picker = renderRestored(PROD, { strict: true })
  await waitFor(() => expect(picker.result.current.loading).toBe(false))
  await act(async () => {})
  expect(picker.runs).toHaveLength(1)
})

const cases: [string, Partial<ConnectionTarget>, ContextList, string][] = [
  [
    "the digest differs",
    {},
    {
      contexts: [candidate("prod", "fp-other")],
      missing: null,
      skipped: [],
    },
    CHANGED_NOTICE,
  ],
  [
    "there is no current digest (no key)",
    {},
    { contexts: [candidate("prod", null)], missing: null, skipped: [] },
    '"prod" from the last session was not connected automatically. Check the command and connect.',
  ],
  [
    "the key was recreated in this launch, so a differing digest is not called a change",
    {},
    {
      contexts: [candidate("prod", "fp-other")],
      missing: null,
      skipped: [],
      keyRenewed: true,
    },
    '"prod" from the last session was not connected automatically. Check the command and connect.',
  ],
  [
    "there is no saved digest",
    { fingerprint: null },
    { contexts: [candidate("prod", "fp-prod")], missing: null, skipped: [] },
    '"prod" from the last session was not connected automatically. Check the command and connect.',
  ],
  [
    // Even if the digest matches, stop so as not to connect with another account
    "an AWS profile was saved but can no longer be applied",
    { awsProfile: "prod-admin" },
    { contexts: [candidate("prod", "fp-prod")], missing: null, skipped: [] },
    '"prod" was saved with the AWS profile "prod-admin", but the kubeconfig now sets a profile itself or no longer runs aws, so "prod-admin" is not used. Check the command and connect.',
  ],
  [
    "the context is gone",
    {},
    { contexts: [candidate("dev", "fp-dev")], missing: null, skipped: [] },
    'The context "prod" from the last session is no longer in the kubeconfig.',
  ],
  [
    "the default path has no file",
    { source: { kind: "default" } },
    { contexts: [], missing: "/home/me/.kube/config", skipped: [] },
    'Could not restore "prod" from the last session.',
  ],
]

for (const [name, change, found, notice] of cases) {
  it(`does not auto connect and shows why when ${name}`, async () => {
    const picker = renderRestored({ ...PROD, ...change }, { found })
    await waitFor(() =>
      expect(picker.result.current.restoreNotice).toBe(notice),
    )
    expect(picker.runs).toEqual([])
    expect(picker.connects).toEqual([])
  })
}

it("when the kubeconfig file cannot be read, says it could not be restored along with why", async () => {
  const picker = renderRestored(PROD, {
    listError: new Error("No such file"),
  })
  await waitFor(() =>
    expect(picker.result.current.restoreNotice).toBe(
      'Could not restore "prod" from the last session.',
    ),
  )
  expect(picker.result.current.error).toContain("No such file")
  expect(picker.runs).toEqual([])
})

it("a tab of a pasted kubeconfig reads nothing, stays in Pasted text and asks to paste again", async () => {
  const picker = renderRestored({
    source: { kind: "text" },
    context: "pasted",
    fingerprint: "fp",
    awsProfile: null,
  })
  await act(async () => {})
  expect(picker.result.current.mode).toBe("text")
  expect(picker.result.current.loading).toBe(false)
  expect(picker.result.current.restoreNotice).toBe(
    'The pasted kubeconfig of the last session was not saved. Paste it again to connect to "pasted".',
  )
  expect(picker.loaded).toEqual([])
  expect(picker.runs).toEqual([])
})

const WSL: ConnectionTarget = {
  source: { kind: "wsl", distribution: "Ubuntu", path: null, seal: "s" },
  context: "prod",
  fingerprint: "fp-prod",
  awsProfile: null,
}

it("a tab read from WSL verifies the seal, reads the same distribution and connects automatically", async () => {
  const picker = renderRestored(WSL)
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  const source = { kind: "wsl", distribution: "Ubuntu" }
  expect(picker.unsealed).toEqual([[source, "s"]])
  expect(picker.loaded).toEqual([])
  expect(picker.result.current.mode).toBe("wsl")
  expect(picker.result.current.distribution).toBe("Ubuntu")
  await act(() => picker.runs[0]())
  expect(picker.connects).toEqual([
    {
      source,
      context: "prod",
      proof: { kind: "restored", fingerprint: "fp-prod" },
    },
  ])
  // Keeps the distribution name and new seal for the next launch
  expect(picker.connected[0][1].source).toEqual({
    ...WSL.source,
    seal: "seal-prod",
  })
})

it("WSL without a seal or with a mismatched seal is not read, and the default path picker shows why", async () => {
  for (const [target, sealed] of [
    [{ ...WSL, source: { ...WSL.source, seal: null } }, true],
    [WSL, false],
  ] as const) {
    const picker = renderRestored(target as ConnectionTarget, { sealed })
    await waitFor(() => expect(picker.loaded).toEqual([{ kind: "default" }]))
    await waitFor(() => expect(picker.result.current.loading).toBe(false))
    expect(picker.result.current.mode).toBe("default")
    expect(picker.result.current.restoreNotice).toBe(
      'The WSL distribution of "prod" could not be confirmed, so it was not read. Choose WSL and the distribution again to connect.',
    )
    // Even if the default path has a context with the same name and digest, does not connect
    // automatically
    expect(picker.runs).toEqual([])
    cleanup()
  }
})

it("changing the source after the request clears the notice and does not connect when its turn comes", async () => {
  const picker = renderRestored(PROD)
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  act(() => picker.result.current.changeMode("default"))
  expect(picker.result.current.restoreNotice).toBe("")
  await act(() => picker.runs[0]())
  expect(picker.connects).toEqual([])
})

it("the reason for stopping disappears when the source changes", async () => {
  const picker = renderRestored(PROD, {
    found: {
      contexts: [candidate("dev", "fp-dev")],
      missing: null,
      skipped: [],
    },
  })
  await waitFor(() => expect(picker.result.current.restoreNotice).not.toBe(""))
  act(() => picker.result.current.changeMode("default"))
  expect(picker.result.current.restoreNotice).toBe("")
})

it("connecting manually after the request means no second connection when its turn comes", async () => {
  const picker = renderRestored(PROD)
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  await act(() => picker.result.current.connect())
  await act(() => picker.runs[0]())
  expect(picker.connects).toHaveLength(1)
})

it("cancelling the auto connect wait advances the queue without awaiting exec, and disconnects a late one", async () => {
  let finish: (connection: ClusterConnection) => void = () => {}
  const picker = renderRestored(PROD, {
    connect: () =>
      new Promise((resolve) => {
        finish = (connection) => resolve({ kind: "connected", connection })
      }),
  })
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  let released = false
  act(() => {
    void picker.runs[0]().then(() => {
      released = true
    })
  })
  expect(picker.result.current.connecting).toBe(true)
  act(() => picker.result.current.cancel())
  await act(async () => {})
  expect(released).toBe(true)
  // A canceled tab has its saved digest removed so the next launch does not connect automatically
  expect(picker.forgotten()).toBe(1)
  await act(async () => finish(CONNECTION))
  expect(picker.connected).toEqual([])
  expect(picker.disconnected).toEqual(["c1"])
})

it("cancelling auto connect after waiting keeps the saved digest and advances the queue", async () => {
  const answers = [
    () =>
      Promise.reject(
        new ConnectFailed({
          ...connectFailureOf("could not connect"),
          stage: "dns",
          retryWhenReachable: true,
        }),
      ),
    () => new Promise<ConnectOutcome>(() => {}),
  ]
  const picker = renderRestored(PROD, {
    connect: () => answers.shift()?.() ?? Promise.reject("no answer"),
  })
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  await act(() => picker.runs[0]())
  expect(picker.result.current.failure?.stage).toBe("dns")

  await act(() => picker.result.current.connectWhenReachable())
  let released = false
  act(() => {
    void picker.runs[1]().then(() => {
      released = true
    })
  })
  // Has Rust verify with the last launch's digest unchanged
  expect(picker.connects[1].proof).toEqual({
    kind: "restored",
    fingerprint: "fp-prod",
  })
  act(() => picker.result.current.cancel())
  await act(async () => {})
  expect(released).toBe(true)
  expect(picker.forgotten()).toBe(0)
})

it("cancelling a manually started connection keeps the saved digest", async () => {
  const picker = renderRestored(PROD, {
    connect: () => new Promise(() => {}),
  })
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  act(() => void picker.result.current.connect())
  expect(picker.result.current.connecting).toBe(true)
  act(() => picker.result.current.cancel())
  expect(picker.forgotten()).toBe(0)
})

it("closing the tab leaves the queue unblocked by running or queued auto connects", async () => {
  const picker = renderRestored(PROD, {
    connect: () => new Promise(() => {}),
  })
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  let released = false
  act(() => {
    void picker.runs[0]().then(() => {
      released = true
    })
  })
  picker.unmount()
  await act(async () => {})
  expect(released).toBe(true)

  // If closed while waiting in the queue, ends at once even when its turn comes
  const waiting = renderRestored(PROD)
  await waitFor(() => expect(waiting.runs).toHaveLength(1))
  waiting.unmount()
  await waiting.runs[0]()
  expect(waiting.connects).toEqual([])
})
