import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useNamedPicker } from "@/adapter/in/hooks/tests/named-picker"
import type { PickerRestore } from "@/adapter/in/hooks/useClusterPicker"
import type { ClusterContext, KubeconfigSource } from "@/domain/cluster"
import { ConnectFailed, connectFailureOf } from "@/domain/connect-failure"
import type { ConnectionTarget } from "@/domain/tabs"
import type {
  ConnectOutcome,
  ConnectProof,
  FolderListing,
  RestoredContexts,
} from "@/port/cluster-api"

afterEach(cleanup)

const context = (
  name: string,
  extra: Partial<ClusterContext> = {},
): ClusterContext => ({
  name,
  server: `https://${name}.example.com`,
  current: name === "dev",
  command: null,
  fingerprint: `fp-${name}`,
  definitionDigest: `digest-${name}`,
  ...extra,
})

// A context connecting via the aws command
const AWS = { command: "aws eks get-token", acceptsAwsProfile: true }

const listOf = (contexts: ClusterContext[]) => ({
  contexts,
  missing: null,
  skipped: [],
  seal: "seal-now",
})

const CONNECTED: ConnectOutcome = {
  kind: "connected",
  connection: { id: "c1", context: "prod", server: "https://prod" },
  fingerprint: "fp-with-profile",
}

interface Call {
  source: KubeconfigSource
  context: string
  proof: ConnectProof
  awsProfile: string | null | undefined
}

// Renders the picker hook and collects requests and results
function setup({
  contexts = [context("dev"), context("prod", AWS)],
  restored = { kind: "listed", list: listOf(contexts) } as RestoredContexts,
  folder = { kind: "unsealed" } as FolderListing,
  savedFolder = null as { path: string; seal: string | null } | null,
  restore = null as ConnectionTarget | null,
  connect = async () => CONNECTED,
  profiles = async () => ["dev", "ops"],
} = {}) {
  const calls: Call[] = []
  const waits: Call[] = []
  const reads: unknown[] = []
  const connected: [ConnectionTarget, boolean][] = []
  const remembered: unknown[] = []
  const runs: (() => Promise<void>)[] = []
  let forgotten = 0
  const api: Parameters<typeof useNamedPicker>[0] = {
    listContexts: async (source) => {
      reads.push(source)
      return listOf(contexts)
    },
    listRestoredContexts: async (source, seal) => {
      reads.push([source, seal])
      return restored
    },
    listFolderContexts: async (path, seal) => {
      reads.push([path, seal])
      return folder
    },
    listAwsProfiles: async () => {
      reads.push("profiles")
      return profiles()
    },
    connect: async (source, context, proof, options) => {
      calls.push({ source, context, proof, awsProfile: options?.awsProfile })
      return connect()
    },
    waitUntilReachable: async (source, context, proof, { awsProfile }) => {
      waits.push({ source, context, proof, awsProfile })
      return { kind: "reached" }
    },
    disconnect: async () => {},
  }
  const desktop = {
    pickKubeconfigFile: async () => null,
    pickKubeconfigFolder: async () => "/home/me/clusters",
  }
  const pickerRestore: PickerRestore | null = restore && {
    target: restore,
    forget: () => {
      forgotten += 1
    },
  }
  const { result } = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      (_, target, restored) => connected.push([target, restored]),
      () => {},
      { enqueue: (run) => runs.push(run) },
      pickerRestore,
      { saved: savedFolder, remember: (folder) => remembered.push(folder) },
    ),
  )
  const loaded = () => waitFor(() => expect(result.current.loading).toBe(false))
  return {
    result,
    calls,
    waits,
    reads,
    connected,
    remembered,
    runs,
    loaded,
    forgotten: () => forgotten,
  }
}

const PROD: ConnectionTarget = {
  source: { kind: "default" },
  context: "prod",
  fingerprint: "fp-saved",
  awsProfile: "ops",
}

it("connecting with a profile passes it to the command and saves it with Rust's digest, not carrying it over", async () => {
  const picker = setup()
  await picker.loaded()
  // Targets that cannot choose show no field and do not read local config
  expect(picker.result.current.aws).toBeNull()
  expect(picker.reads).not.toContain("profiles")

  act(() => picker.result.current.select("prod"))
  await waitFor(() =>
    expect(picker.result.current.aws).toEqual({
      profile: null,
      names: ["dev", "ops"],
      error: "",
    }),
  )
  act(() => picker.result.current.chooseAwsProfile("ops"))
  act(() => picker.result.current.select("dev"))
  act(() => picker.result.current.select("prod"))
  expect(picker.result.current.aws?.profile).toBeNull()

  act(() => picker.result.current.chooseAwsProfile("ops"))
  await act(() => picker.result.current.connect())
  expect(picker.calls).toEqual([
    {
      source: { kind: "default" },
      context: "prod",
      proof: { kind: "shown", definitionDigest: "digest-prod" },
      awsProfile: "ops",
    },
  ])
  expect(picker.connected).toEqual([
    [{ ...PROD, fingerprint: "fp-with-profile" }, false],
  ])
})

it("when profile names cannot be read, shows why and still allows connecting", async () => {
  const picker = setup({
    contexts: [context("dev", AWS)],
    profiles: async () => {
      throw "could not read the file"
    },
  })
  await waitFor(() =>
    expect(picker.result.current.aws?.error).toBe("Could not read the file"),
  )
  await act(() => picker.result.current.connect())
  expect(picker.calls[0].awsProfile).toBeNull()
})

it("restoring from the last launch has Rust verify the saved digest and profile pair and connects automatically", async () => {
  const picker = setup({ restore: PROD })
  await waitFor(() => expect(picker.runs).toHaveLength(1))
  await act(() => picker.runs[0]())
  expect(picker.calls).toEqual([
    {
      source: { kind: "default" },
      context: "prod",
      proof: { kind: "restored", fingerprint: "fp-saved" },
      awsProfile: "ops",
    },
  ])
  expect(picker.connected[0][1]).toBe(true)
})

it("starting a search while the last target loads prevents auto connect and keeps only the selection", async () => {
  const picker = setup({ restore: PROD })
  expect(picker.result.current.loading).toBe(true)
  act(() => picker.result.current.startSearch())
  await picker.loaded()
  for (const run of picker.runs) await act(run)
  expect(picker.calls).toEqual([])
  expect(picker.result.current.selected).toBe("prod")
  expect(picker.result.current.aws?.profile).toBe("ops")
})

it("when the re-read drops the selection and picks another candidate, the profile is not carried over", async () => {
  const contexts = [context("prod", { ...AWS, current: true })]
  const picker = setup({
    contexts,
    connect: async () => {
      contexts[0] = context("other", { ...AWS, current: true })
      return { kind: "changed" }
    },
  })
  await picker.loaded()
  act(() => picker.result.current.chooseAwsProfile("ops"))
  await act(() => picker.result.current.connect())
  await waitFor(() => expect(picker.result.current.selected).toBe("other"))
  expect(picker.result.current.aws?.profile).toBeNull()
})

it("even on a launch after cancelling auto connect, the manual connection profile stays as saved", async () => {
  const first = setup({ restore: PROD, connect: () => new Promise(() => {}) })
  await waitFor(() => expect(first.runs).toHaveLength(1))
  act(() => void first.runs[0]())
  act(() => first.result.current.cancel())
  expect(first.forgotten()).toBe(1)
  // Remains on the canceled screen too
  expect(first.result.current.aws?.profile).toBe("ops")

  // The digest was removed, so the next launch connects manually
  const next = setup({ restore: { ...PROD, fingerprint: null } })
  await waitFor(() =>
    expect(next.result.current.restoreNotice).toContain(
      "was not connected automatically",
    ),
  )
  expect(next.runs).toEqual([])
  expect(next.result.current.selected).toBe("prod")
  await act(() => next.result.current.connect())
  expect(next.calls[0]).toMatchObject({ context: "prod", awsProfile: "ops" })
})

it("keeps the profile when Rust reports a change and when waiting after a failed automatic connection", async () => {
  const changed = setup({
    restore: PROD,
    connect: async () => ({ kind: "changed" }),
  })
  await waitFor(() => expect(changed.runs).toHaveLength(1))
  await act(() => changed.runs[0]())
  expect(changed.result.current.restoreNotice).toContain("changed")
  expect(changed.result.current.aws?.profile).toBe("ops")

  const failing = setup({
    restore: PROD,
    connect: async () => {
      throw new ConnectFailed({
        ...connectFailureOf("refused"),
        stage: "tcp",
        retryWhenReachable: true,
      })
    },
  })
  await waitFor(() => expect(failing.runs).toHaveLength(1))
  await act(() => failing.runs[0]())
  await act(() => failing.result.current.connectWhenReachable())
  expect(failing.waits[0].awsProfile).toBe("ops")
  await act(() => failing.runs[1]())
  expect(failing.calls[1].awsProfile).toBe("ops")
})

it("a recent target is read from its saved source and selected with its profile, without auto connect", async () => {
  const picker = setup()
  await picker.loaded()
  const source = { kind: "file", path: "/k/prod", seal: "seal" } as const
  act(() => picker.result.current.chooseRecent({ ...PROD, source }))
  await picker.loaded()
  // A path saved in the settings file is read after verifying the seal
  expect(picker.reads).toContainEqual([
    { kind: "file", path: "/k/prod" },
    "seal",
  ])
  expect(picker.result.current).toMatchObject({
    mode: "file",
    path: "/k/prod",
    selected: "prod",
    restoreNotice: "",
  })
  expect(picker.result.current.aws?.profile).toBe("ops")
  expect(picker.runs).toEqual([])
  expect(picker.calls).toEqual([])

  await act(() => picker.result.current.connect())
  expect(picker.calls[0]).toMatchObject({
    source: { kind: "file", path: "/k/prod" },
    proof: { kind: "shown", definitionDigest: "digest-prod" },
    awsProfile: "ops",
  })
})

it("when a recent target cannot be read or found, preselects no substitute", async () => {
  const file = { kind: "file", path: "/k/prod", seal: "seal" } as const
  const unsealed = setup({ restored: { kind: "unsealed" } })
  await unsealed.loaded()
  for (const source of [file, { ...file, seal: null }]) {
    act(() => unsealed.result.current.chooseRecent({ ...PROD, source }))
    await unsealed.loaded()
    expect(unsealed.result.current).toMatchObject({
      mode: "default",
      selected: "",
      restoreNotice:
        'The kubeconfig file of "prod" could not be confirmed, so it was not read. Choose the file again to connect.',
    })
  }

  const gone = setup({ contexts: [context("dev")] })
  await gone.loaded()
  act(() => gone.result.current.chooseRecent(PROD))
  await gone.loaded()
  expect(gone.result.current).toMatchObject({
    selected: "",
    restoreNotice: 'The context "prod" is no longer in the kubeconfig.',
  })
  await act(() => gone.result.current.connect())
  expect(gone.calls).toEqual([])
})

const FOLDER: FolderListing = {
  kind: "listed",
  folder: {
    files: ["a", "b"].map((name) => ({
      path: `/home/me/clusters/${name}`,
      name,
      list: { ...listOf([context("admin")]), seal: `seal-${name}` },
    })),
    failed: [],
    others: 1,
    unchecked: 0,
    seal: "seal-folder",
  },
}

it("folder candidates are split by file and connect with the chosen file; the folder is kept with its seal", async () => {
  const picker = setup({ folder: FOLDER })
  await picker.loaded()
  act(() => picker.result.current.changeMode("folder"))
  expect(picker.result.current.path).toBe("")
  await act(() => picker.result.current.pickFolder())
  await picker.loaded()
  expect(picker.reads).toContainEqual(["/home/me/clusters", null])
  expect(picker.remembered).toEqual([
    { path: "/home/me/clusters", seal: "seal-folder" },
  ])
  const { choices } = picker.result.current
  expect(choices.map(({ file }) => file)).toEqual(["a", "b"])
  // There is a context with the same name, so do not preselect it on our own
  expect(picker.result.current.selected).toBe("")

  act(() => picker.result.current.select(choices[1].id))
  await act(() => picker.result.current.connect())
  const path = "/home/me/clusters/b"
  expect(picker.calls[0].source).toEqual({ kind: "file", path })
  expect(picker.connected[0][0].source).toEqual({
    kind: "file",
    path,
    seal: "seal-b",
  })
})

it("reads the previous folder by sending its seal, and asks to choose again if it does not match", async () => {
  const savedFolder = { path: "/home/me/clusters", seal: "seal-folder" }
  const picker = setup({ folder: FOLDER, savedFolder })
  await picker.loaded()
  act(() => picker.result.current.changeMode("folder"))
  await picker.loaded()
  expect(picker.reads).toContainEqual(["/home/me/clusters", "seal-folder"])
  expect(picker.result.current.choices).toHaveLength(2)
  expect(picker.remembered).toEqual([])

  for (const seal of ["seal-folder", null]) {
    const refused = setup({ savedFolder: { ...savedFolder, seal } })
    await refused.loaded()
    act(() => refused.result.current.changeMode("folder"))
    await waitFor(() =>
      expect(refused.result.current.restoreNotice).toBe(
        "The folder you chose before could not be confirmed, so it was not read. Choose the folder again.",
      ),
    )
    expect(refused.result.current).toMatchObject({
      mode: "folder",
      path: "",
      choices: [],
      loading: false,
    })
  }
})
