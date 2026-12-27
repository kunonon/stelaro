import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { PodFiles } from "@/adapter/in/components/PodFiles"
import type { TransferState } from "@/adapter/in/hooks/transfer-run"

afterEach(cleanup)

function show(transfer: Partial<TransferState>) {
  render(
    <PodFiles
      pod={{ name: "web-1", namespace: "shop", connection: "dev" }}
      containers={[{ name: "app", ephemeral: false, sidecar: false }]}
      readOnly={false}
      transfer={{
        status: "idle",
        direction: "upload",
        bytes: 0,
        total: null,
        path: null,
        error: "",
        warning: null,
        check: null,
        ...transfer,
      }}
      onUpload={vi.fn()}
      onDownload={vi.fn()}
      onConfirmUpload={vi.fn()}
      onCancel={vi.fn()}
      onReveal={vi.fn()}
    />,
  )
}

it("places the announcement region even before anything has started", () => {
  show({})
  expect(screen.getByRole("status").textContent).toBe("")
})

it("announces only that sending started, not the progress", () => {
  show({ status: "running", bytes: 512, total: 1024 })
  expect(screen.getByRole("status").textContent).toBe("Upload started")
  // Progress is visible but is not an announcement target.
  expect(
    screen.getByText("Uploading… 0.5 of 1.0 KiB").closest("[aria-hidden=true]"),
  ).toBeTruthy()
})

it("shows a spinner and the seconds since start during a transfer", () => {
  show({
    status: "running",
    direction: "download",
    bytes: 13 * 1024 * 1024,
    startedAt: Date.now() - 42_500,
  })
  const line = screen.getByText("Downloading… 13.0 MiB").parentElement
  expect(line?.querySelector("[data-slot=spinner]")).toBeTruthy()
  expect(line?.textContent).toBe("Downloading… 13.0 MiB42s")
})

it("also announces only that it started while downloading", () => {
  show({ status: "running", direction: "download", bytes: 2048 })
  expect(screen.getByRole("status").textContent).toBe("Download started")
})

it("shows where it was placed once sending finishes", () => {
  show({ status: "done", path: "/data" })
  expect(screen.getByRole("status").textContent).toBe("Uploaded to /data")
})

it("shows where it was saved once downloading finishes", () => {
  show({ status: "done", direction: "download", path: "/Users/me/app.log" })
  expect(screen.getByRole("status").textContent).toBe(
    "Saved to /Users/me/app.log",
  )
})

it("shows the reason as an alert when sending fails", () => {
  show({ status: "failed", error: "tar not found" })
  expect(screen.getByRole("alert").textContent).toBe(
    "Upload failed: tar not found",
  )
  // The failure text is not read on top of the status region.
  expect(screen.getByRole("status").textContent).toBe("")
})

it("says that extracted files may remain, as on cancel, when it fails after sending started", () => {
  show({ status: "failed", total: 1024, error: "the time limit was reached" })
  expect(screen.getByRole("alert").textContent).toBe(
    "Upload failed: the time limit was reached\nFiles already extracted may remain in the container.",
  )
})

it("shows the reason as an alert when downloading fails", () => {
  show({ status: "failed", direction: "download", error: "no such file" })
  expect(screen.getByRole("alert").textContent).toBe(
    "Download failed: no such file",
  )
})

it("says that extracted files may remain in the container when sending is canceled", () => {
  show({ status: "cancelled" })
  expect(screen.getByRole("status").textContent).toBe(
    "Upload cancelled. Files already extracted may remain in the container.",
  )
})

it("does not say anything may remain when downloading is canceled", () => {
  show({ status: "cancelled", direction: "download" })
  expect(screen.getByRole("status").textContent).toBe("Download cancelled")
})

it("shows anything skipped during download below the saved location and announces it together", () => {
  const warning =
    "Skipped 1 symbolic link that points outside the folder: etc/localtime"
  show({ status: "done", direction: "download", path: "/dl/etc", warning })
  expect(screen.getByRole("status").textContent).toBe(
    `Saved to /dl/etc ${warning}`,
  )
  // The visible line does not repeat the announcement.
  const shown = screen
    .getAllByText(warning)
    .find((element) => element.tagName === "P")
  expect(shown?.getAttribute("aria-hidden")).toBe("true")
})

it("does not show the skipped notice on failure", () => {
  show({
    status: "failed",
    direction: "download",
    error: "no such file",
    warning: "Skipped 1 special file: etc/fifo",
  })
  expect(screen.queryByText("Skipped 1 special file: etc/fifo")).toBeNull()
})

it("says in the description that Upload overwrites files of the same name", () => {
  show({})
  expect(
    screen.getByText(
      /Upload overwrites files with the same name in the destination folder\./,
    ),
  ).toBeTruthy()
})
