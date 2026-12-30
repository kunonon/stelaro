import { act, cleanup, renderHook } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it } from "vitest"
import { useResourceMemory } from "@/adapter/in/hooks/useResourceMemory"
import { useSavedVersions } from "@/adapter/in/hooks/useSavedVersions"

afterEach(cleanup)

const map = (version: string, data: Record<string, string>, uid = "u1") => ({
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: { name: "a", namespace: "shop", uid, resourceVersion: version },
  data,
})
const V1 = map("1", { color: "red", size: "s" })
const V2 = map("2", { color: "blue", size: "s" })

function setup({
  secret = false,
  copyFails = false,
  gate = Promise.resolve(),
} = {}) {
  const copied: string[] = []
  const edited: string[] = []
  const refreshes: number[] = []
  const hook = renderHook(
    ({
      object,
      dirty,
      readAt = 1,
      lost = false,
    }: {
      object: unknown
      dirty: boolean
      readAt?: number
      lost?: boolean
    }) => {
      const memory = useResourceMemory()
      const [text, setText] = useState("")
      return useSavedVersions({
        memory,
        object,
        readAt,
        secret,
        lost,
        resource: "ConfigMap a in shop",
        cluster: "dev",
        editor: {
          dirty,
          text,
          setText: (text) => {
            edited.push(text)
            setText(text)
          },
        },
        refresh: async () => {
          refreshes.push(1)
          await gate
          throw "timed out"
        },
        copy: async (text) => {
          if (copyFails) throw "no clipboard"
          copied.push(text)
        },
        localTime: { short: (at) => `t${at}`, long: (at) => `long ${at}` },
      })
    },
    {
      initialProps: { object: V2 as unknown, dirty: false } as {
        object: unknown
        dirty: boolean
        readAt?: number
        lost?: boolean
      },
    },
  )
  const { result } = hook
  const reasons = () => result.current.menu.map(({ disabled }) => disabled)
  const select = (at: number) =>
    act(async () => result.current.menu[at].select())
  return { ...hook, copied, edited, refreshes, reasons, select }
}

it("disables both actions with a reason when there are no saves", async () => {
  const { result, reasons } = setup()
  expect(reasons()).toEqual([
    "Nothing was saved from this tab",
    "Nothing was saved from this tab",
  ])
  expect(result.current.openPrevious?.disabled).toBe(
    "Nothing was saved from this tab",
  )
})

it("lists saved versions newest first, and puts a body with only the selected save reverted into the editor", async () => {
  const { result, rerender, edited, refreshes, select } = setup()
  const V3 = map("3", { color: "blue", size: "m" })
  act(() => result.current.record(10, V1, V2))
  act(() => result.current.record(20, V2, V3))
  rerender({ object: V3, dirty: false })
  // Re-reads the current contents on open. Even if unreadable, opens with the last read contents.
  await select(1)
  expect(refreshes).toHaveLength(1)
  expect(result.current.view?.readError).toBe(
    "Could not read the latest version: Timed out",
  )
  expect(result.current.view?.options.map(({ label }) => label)).toEqual([
    "Saved at t20",
    "Saved at t10",
  ])
  expect(result.current.view?.restored).toEqual(["data.size"])

  // Once read successfully later, the failure reason is cleared.
  rerender({ object: V3, dirty: false, readAt: 2 })
  expect(result.current.view?.readError).toBe("")

  act(() => result.current.view?.onSelect(10))
  expect(result.current.view?.restored).toEqual(["data.color"])
  expect(result.current.view?.before).toContain("color: blue")
  expect(result.current.view?.after).toContain("color: red")
  act(() => result.current.view?.onEdit())
  expect(result.current.view).toBeNull()
  // The later save (size) is kept, and the version is the current one.
  expect(edited[0]).toContain("color: red")
  expect(edited[0]).toContain("size: m")
  expect(edited[0]).toContain('resourceVersion: "3"')
})

it("while editing, cannot open versions but can copy the diff", async () => {
  const { result, rerender, copied, reasons, select } = setup()
  act(() => result.current.record(10, V1, V2))
  rerender({ object: V2, dirty: true })
  expect(reasons()).toEqual([null, "Save or revert your changes first"])
  expect(result.current.openPrevious?.disabled).toBe(
    "Save or revert your changes first",
  )
  await select(1)
  expect(result.current.view).toBeNull()
  await select(0)
  expect(result.current.menu[0].label).toBe("Copy as diff (saved at t10)")
  expect(copied[0]).toContain("ConfigMap a in shop on dev\nSaved at long 10\n")
  expect(copied[0]).toContain("-  color: red\n+  color: blue\n")
  expect(result.current.notice).toBe("Copied the diff of the save at t10")
})

it("shows the reason when copying fails", async () => {
  const { result, select } = setup({ copyFails: true })
  act(() => result.current.record(10, V1, V2))
  await select(0)
  expect(result.current.notice).toBe("Could not copy the diff: no clipboard")
})

it("shows no versions of the previous object when the uid changes", () => {
  const { result, rerender, reasons } = setup()
  act(() => result.current.record(10, V1, V2))
  expect(reasons()).toEqual([null, null])
  rerender({ object: map("9", { color: "blue" }, "u2"), dirty: false })
  expect(reasons()[1]).toBe("Nothing was saved from this tab")
})

it("for a Secret, cannot open versions, and the copied text has only the changed key names", async () => {
  const { result, copied, reasons, select } = setup({ secret: true })
  act(() => result.current.record(10, V1, V2))
  expect(reasons()).toEqual([null, "Versions of a Secret are not kept"])
  expect(result.current.openPrevious).toBeNull()
  await select(0)
  expect(copied[0]).toContain("  data.color: changed\n")
  expect(copied[0]).not.toMatch(/red|blue/)
})

it("discards the oldest saves beyond 20, and reports that they were discarded", async () => {
  const { result, select } = setup()
  act(() => {
    for (let at = 1; at <= 20; at++) result.current.record(at, V1, V2)
  })
  await select(1)
  expect(result.current.view?.dropped).toBe(false)
  act(() => result.current.record(21, V1, V2))
  await select(1)
  expect(result.current.view?.options).toHaveLength(20)
  expect(result.current.view?.options[0].at).toBe(21)
  expect(result.current.view?.dropped).toBe(true)
})

it("cannot open previous versions of an object gone or recreated, and closes the open screen", async () => {
  const { result, rerender, reasons, select } = setup()
  act(() => result.current.record(1, V1, V2))
  await select(1)
  expect(result.current.view).not.toBeNull()

  rerender({ object: V2, dirty: false, lost: true })
  expect(result.current.view).toBeNull()
  const reason = "This resource no longer exists or was recreated"
  // The saved diff can still be copied.
  expect(reasons()).toEqual([null, reason])
  expect(result.current.openPrevious?.disabled).toBe(reason)
  await select(1)
  expect(result.current.view).toBeNull()

  // Once a new object is shown, looks only at saves of that uid.
  rerender({ object: map("9", { color: "red" }, "u2"), dirty: false })
  expect(result.current.view).toBeNull()
  expect(reasons()[1]).toBe("Nothing was saved from this tab")
})

it("reports whether the current contents are being re-read until the response arrives", async () => {
  let answer = () => {}
  const gate = new Promise<void>((resolve) => {
    answer = resolve
  })
  const { result, select } = setup({ gate })
  act(() => result.current.record(10, V1, V2))
  await select(1)
  expect(result.current.view?.reading).toBe(true)
  await act(async () => answer())
  expect(result.current.view).toMatchObject({
    reading: false,
    readError: "Could not read the latest version: Timed out",
  })
})
