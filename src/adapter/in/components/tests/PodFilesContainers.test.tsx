import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { PodFiles } from "@/adapter/in/components/PodFiles"

afterEach(cleanup)

it("marks sidecar and ephemeral containers in the container options the same way as the terminal", () => {
  render(
    <PodFiles
      pod={{ name: "web-1", namespace: "shop", connection: "dev" }}
      containers={[
        { name: "app", ephemeral: false, sidecar: false },
        { name: "proxy", ephemeral: false, sidecar: true },
        { name: "debug", ephemeral: true, sidecar: false },
      ]}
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
      }}
      onUpload={vi.fn()}
      onDownload={vi.fn()}
      onConfirmUpload={vi.fn()}
      onCancel={vi.fn()}
      onReveal={vi.fn()}
    />,
  )
  // Do not count the options of Upload's Owner.
  const options = within(screen.getByRole("combobox", { name: "Container" }))
    .getAllByRole("option")
    .map((o) => o.textContent)
  expect(options).toEqual(["app", "proxy (sidecar)", "debug (ephemeral)"])
})
