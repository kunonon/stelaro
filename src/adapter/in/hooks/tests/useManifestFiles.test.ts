import { act, cleanup, renderHook } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it } from "vitest"
import { useManifestFiles } from "@/adapter/in/hooks/useManifestFiles"
import { encodeBase64, encodeText } from "@/domain/base64"

afterEach(cleanup)

const file = (
  name: string,
  content: string | null,
  error: string | null = null,
) => ({
  path: `/work/${name}`,
  name,
  content,
  error,
})

function show(before: string, files: ReturnType<typeof file>[] | null) {
  const { result } = renderHook(() => {
    const [text, setText] = useState(before)
    return {
      text,
      files: useManifestFiles(
        {
          pickUploadFiles: async () => files?.map(({ path }) => path) ?? null,
          readDataFiles: async () => files ?? [],
        },
        setText,
      ),
    }
  })
  return {
    view: () => result.current,
    choose: () => act(async () => result.current.files.choose()),
  }
}

it("appends the chosen files after the existing text, separated by `---`", async () => {
  const shown = show("a: 1", [
    file("b.yaml", encodeText("\ufeffb: 2\r\nc: 3")),
    file("d.yaml", encodeText("d: 4\n")),
  ])
  await shown.choose()
  expect(shown.view().text).toBe("a: 1\n---\nb: 2\nc: 3\n---\nd: 4\n")
  expect(shown.view().files.errors).toEqual([])
})

it("shows the reason for unreadable files and adds only those read; changes nothing on cancel", async () => {
  const shown = show("", [
    file("large.yaml", null, "Larger than 1 MiB"),
    file("image.png", encodeBase64(new Uint8Array([0xff, 0xd8, 0]))),
    file("a.yaml", encodeText("a: 1\n")),
  ])
  await shown.choose()
  expect(shown.view().text).toBe("a: 1\n")
  expect(shown.view().files.errors).toEqual([
    "large.yaml: Larger than 1 MiB",
    "image.png: This is not a text file",
  ])

  const cancelled = show("a: 1", null)
  await cancelled.choose()
  expect(cancelled.view().text).toBe("a: 1")
})
