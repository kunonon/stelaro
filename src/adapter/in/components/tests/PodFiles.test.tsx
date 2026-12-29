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
        status: "running",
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

it("shows Preparing while preparing to send, until the size is known", () => {
  show({})
  expect(screen.getByText("Preparing upload…")).toBeTruthy()
})

it("shows the number of bytes sent once sending has started and the size is known", () => {
  show({ bytes: 512, total: 1024 })
  expect(screen.queryByText("Preparing upload…")).toBeNull()
  expect(screen.getByText("Uploading… 0.5 of 1.0 KiB")).toBeTruthy()
})

it("does not show Preparing when downloading, even if the size is unknown", () => {
  show({ direction: "download", bytes: 2048 })
  expect(screen.queryByText("Preparing upload…")).toBeNull()
  expect(screen.getByText("Downloading… 2.0 KiB")).toBeTruthy()
})
