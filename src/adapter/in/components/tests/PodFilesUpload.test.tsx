import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { PodFiles } from "@/adapter/in/components/PodFiles"
import type { TransferState } from "@/adapter/in/hooks/transfer-run"

afterEach(cleanup)

function show(transfer: Partial<TransferState>, readOnly = false) {
  const handlers = {
    onUpload: vi.fn(),
    onConfirmUpload: vi.fn(),
    onCancel: vi.fn(),
  }
  render(
    <PodFiles
      pod={{ name: "web-1", namespace: "shop", connection: "dev" }}
      containers={[{ name: "app", ephemeral: false, sidecar: false }]}
      readOnly={readOnly}
      transfer={{
        status: "idle",
        direction: null,
        bytes: 0,
        total: null,
        path: null,
        error: "",
        warning: null,
        check: null,
        ...transfer,
      }}
      onDownload={vi.fn()}
      onReveal={vi.fn()}
      {...handlers}
    />,
  )
  return handlers
}

const owner = () =>
  screen.getByRole("combobox", { name: "Owner" }) as HTMLSelectElement

it("defaults the owner to Container user, and passes the chosen value when sending", () => {
  const { onUpload } = show({})
  expect(owner().value).toBe("container")
  expect(
    [...owner().options].map((option) => [option.value, option.text]),
  ).toEqual([
    ["container", "Container user"],
    ["archive", "Same as this computer (like kubectl cp)"],
  ])

  fireEvent.click(screen.getByRole("button", { name: "Choose files…" }))
  expect(onUpload).toHaveBeenLastCalledWith("app", "/tmp", false, "container")

  fireEvent.change(owner(), { target: { value: "archive" } })
  fireEvent.click(screen.getByRole("button", { name: "Choose folder…" }))
  expect(onUpload).toHaveBeenLastCalledWith("app", "/tmp", true, "archive")
})

it("does not allow choosing the owner while sending or readonly", () => {
  show({ status: "running", direction: "upload" })
  expect(owner().disabled).toBe(true)
  cleanup()
  show({}, true)
  expect(owner().disabled).toBe(true)
})

it("asks, showing the name, when the destination has the same name, answered with Overwrite or Cancel", () => {
  const { onConfirmUpload, onCancel } = show({
    status: "confirming",
    direction: "upload",
    check: { checked: true, existing: ["a.txt", "logs"], destination: "/srv" },
  })
  expect(screen.getByRole("alert").textContent).toContain(
    "Upload to pod web-1 in namespace shop on dev? Already in /srv: a.txt, logs. Uploading overwrites files with the same names (other files in existing folders are kept).",
  )
  // While asking, what is sent and the destination cannot be changed, and no other transfer is
  // started.
  expect(owner().disabled).toBe(true)
  expect(
    (screen.getByRole("textbox", { name: "To folder" }) as HTMLInputElement)
      .disabled,
  ).toBe(true)
  expect(
    (screen.getByRole("combobox", { name: "Container" }) as HTMLSelectElement)
      .disabled,
  ).toBe(true)
  for (const name of ["Choose files…", "Choose folder…", "Download…"]) {
    expect(
      (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
    ).toBe(true)
  }
  // When shown, move to Cancel, the safe side.
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Cancel" }),
  )

  fireEvent.click(screen.getByRole("button", { name: "Overwrite" }))
  expect(onConfirmUpload).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(onCancel).toHaveBeenCalledTimes(1)
})

it("shows the first 5 and the remaining count when more than 5 names already exist", () => {
  show({
    status: "confirming",
    direction: "upload",
    check: {
      checked: true,
      existing: ["a", "b", "c", "d", "e", "f", "g"],
      destination: "/tmp",
    },
  })
  expect(screen.getByRole("alert").textContent).toContain(
    "Already in /tmp: a, b, c, d, e, and 2 more.",
  )
})

it("says so when it could not be checked, and asks with Upload and Cancel", () => {
  show({
    status: "confirming",
    direction: "upload",
    check: { checked: false, destination: "/data" },
  })
  expect(screen.getByRole("alert").textContent).toContain(
    "Upload to pod web-1 in namespace shop on dev? Could not check /data for items with the same names because the container has no ls. Uploading overwrites files with the same names.",
  )
  expect(screen.getByRole("button", { name: "Upload" })).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Overwrite" })).toBeNull()
})

it("shows each download notice on its own line when there are several", () => {
  show({
    status: "done",
    direction: "download",
    path: "/dl/logs",
    warning:
      "1 file changed while it was being read and may be incomplete: logs/app.log\nSkipped 1 special file: logs/fifo",
  })
  const shown = screen.getByText(/^1 file changed while it was being read/, {
    normalizer: (text) => text,
  })
  expect(shown.className).toContain("whitespace-pre-line")
})
