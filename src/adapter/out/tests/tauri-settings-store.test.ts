import { beforeEach, expect, it, vi } from "vitest"
import { CURRENT_SCHEMA_VERSION } from "@/adapter/out/migrations"
import { TauriSettingsStore } from "@/adapter/out/tauri-settings-store"
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings"
import { SettingsFileError, SettingsRejectedError } from "@/port/settings-store"

const { invoke, appVersion } = vi.hoisted(() => ({
  invoke: vi.fn(),
  appVersion: { value: "" },
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke }))
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: async () => appVersion.value,
}))

// A version one patch above the current shape version.
const [major, minor, patch] = CURRENT_SCHEMA_VERSION.split(".").map(Number)
const NEWER_PATCH_VERSION = `${major}.${minor}.${patch + 1}`

beforeEach(() => {
  invoke.mockReset()
  appVersion.value = CURRENT_SCHEMA_VERSION
})

it("when there is no settings file yet, returns the defaults without asking for the location", async () => {
  invoke.mockResolvedValue(null)

  await expect(new TauriSettingsStore().load()).resolves.toBe(DEFAULT_SETTINGS)
  expect(invoke.mock.calls).toEqual([["read_settings"]])
})

it("saving passes only the body as contents to write_settings", async () => {
  invoke.mockResolvedValue(undefined)
  appVersion.value = NEWER_PATCH_VERSION

  await new TauriSettingsStore().save({ ...DEFAULT_SETTINGS, theme: "light" })

  expect(invoke).toHaveBeenCalledTimes(1)
  const [command, args] = invoke.mock.calls[0]
  expect(command).toBe("write_settings")
  expect(Object.keys(args)).toEqual(["contents"])
  expect(JSON.parse(args.contents)).toMatchObject({
    schemaVersion: NEWER_PATCH_VERSION,
    theme: "light",
  })
})

it("saves with the current shape version even if the app version is older", async () => {
  invoke.mockResolvedValue(undefined)
  appVersion.value = "0.0.1"

  await new TauriSettingsStore().save(DEFAULT_SETTINGS)

  expect(JSON.parse(invoke.mock.calls[0][1].contents).schemaVersion).toBe(
    CURRENT_SCHEMA_VERSION,
  )
})

it("reads back as is a body saved with the same version", async () => {
  let file: string | null = null
  invoke.mockImplementation(
    async (command: string, args?: { contents: string }) => {
      if (command === "write_settings") file = args?.contents ?? null
      return command === "read_settings" ? file : undefined
    },
  )
  const store = new TauriSettingsStore()
  const settings = { ...DEFAULT_SETTINGS, theme: "light" as const }

  await store.save(settings)

  await expect(store.load()).resolves.toEqual(settings)
})

it("fails with a reason without writing values it would reject on next start, leaving the old file", async () => {
  const store = new TauriSettingsStore()
  const cases: [Partial<Settings>, string][] = [
    [{ zoom: 99.5 }, "zoom (expected an integer from 25 to 500)"],
    [{ pinnedKinds: ["/pods", "/pods"] }, "pinnedKinds[1] (duplicate kind)"],
    [
      { links: [{ label: "a", kinds: [], contexts: [], url: "ftp://a" }] },
      "links[0].url (expected a URL that starts with http:// or https://)",
    ],
  ]
  for (const [fields, reason] of cases) {
    await expect(
      store.save({ ...DEFAULT_SETTINGS, ...fields }),
    ).rejects.toEqual(
      new SettingsRejectedError(
        `The settings file was left unchanged because the new settings could not be read back. Invalid fields in the settings file: ${reason}`,
      ),
    )
  }
  expect(invoke).not.toHaveBeenCalled()
})

it("does not write off-type fields (such as a pasted kubeconfig body) to the file even if passed", async () => {
  invoke.mockResolvedValue(undefined)
  const source = { kind: "text", text: "users: [secret]" } as const

  await new TauriSettingsStore().save({
    ...DEFAULT_SETTINGS,
    tabs: [
      {
        target: { source, context: "a", fingerprint: null, awsProfile: null },
        search: null,
        view: "list",
      },
    ],
  })

  const { contents } = invoke.mock.calls[0][1]
  expect(JSON.parse(contents).tabs[0].target.source).toEqual({ kind: "text" })
  expect(contents).not.toContain("secret")
})

it("a body saved by a newer patch version is not read by an older patch version", async () => {
  let file: string | null = null
  invoke.mockImplementation(
    async (command: string, args?: { contents: string }) => {
      if (command === "write_settings") file = args?.contents ?? null
      if (command === "read_settings") return file
      return "/config/settings.json"
    },
  )
  const store = new TauriSettingsStore()
  appVersion.value = NEWER_PATCH_VERSION
  await store.save(DEFAULT_SETTINGS)

  appVersion.value = CURRENT_SCHEMA_VERSION

  await expect(store.load()).rejects.toMatchObject({
    failure: { reason: "newer-version", version: NEWER_PATCH_VERSION },
  })
})

it("throws the reason without asking for the location when the body is rejected", async () => {
  invoke.mockResolvedValue("{")

  const result = await new TauriSettingsStore().load().then(
    () => null,
    (error: unknown) => error,
  )

  expect(result).toBeInstanceOf(SettingsFileError)
  expect((result as SettingsFileError).failure).toEqual({
    reason: "invalid-json",
  })
  expect(invoke.mock.calls).toEqual([["read_settings"]])
})

it("asks for the settings file location with settings_file_path", async () => {
  invoke.mockResolvedValue("/config/settings.json")

  await expect(new TauriSettingsStore().filePath()).resolves.toBe(
    "/config/settings.json",
  )
  expect(invoke.mock.calls).toEqual([["settings_file_path"]])
})

it("rewriting passes the versioned body to reset_settings and returns where the old file was moved", async () => {
  invoke.mockResolvedValue("/config/settings.json.unreadable-20261212T010203Z")
  appVersion.value = NEWER_PATCH_VERSION

  await expect(new TauriSettingsStore().reset(DEFAULT_SETTINGS)).resolves.toBe(
    "/config/settings.json.unreadable-20261212T010203Z",
  )

  expect(invoke).toHaveBeenCalledTimes(1)
  const [command, args] = invoke.mock.calls[0]
  expect(command).toBe("reset_settings")
  expect(Object.keys(args)).toEqual(["contents"])
  expect(JSON.parse(args.contents)).toMatchObject({
    schemaVersion: NEWER_PATCH_VERSION,
    theme: DEFAULT_SETTINGS.theme,
  })
})

it("returns null when the settings file disappeared before rewriting and nothing was moved aside", async () => {
  invoke.mockResolvedValue(null)

  await expect(
    new TauriSettingsStore().reset(DEFAULT_SETTINGS),
  ).resolves.toBeNull()
})

it("a failure of reading itself is thrown as is without rewrapping", async () => {
  const failure = new Error("failed to read /config/settings.json: busy")
  invoke.mockImplementation(async () => {
    throw failure
  })

  await expect(new TauriSettingsStore().load()).rejects.toBe(failure)
})
