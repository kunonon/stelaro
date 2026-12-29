import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { RelatedView } from "@/adapter/in/components/RelatedView"

afterEach(cleanup)

it("counts what could not be checked per kind, and conveys owners outside the chain in text too", () => {
  const row = { current: false, readiness: null }
  render(
    <RelatedView
      value={{
        rows: [
          {
            ...row,
            ref: {
              group: "example.com",
              kind: "Widget",
              namespace: "shop",
              name: "w",
            },
            level: 1,
            aside: true,
            problem: "widgets is forbidden",
          },
          {
            ...row,
            ref: { group: "", kind: "Pod", namespace: "shop", name: "pod" },
            level: 1,
            current: true,
            problem: "",
          },
        ],
        unchecked: [
          {
            what: "Custom resources",
            reason: "discovery is forbidden",
            scope: "custom",
          },
          { what: "Secrets", reason: "forbidden", scope: "kind" },
        ],
        notes: [],
      }}
      error=""
      loading={false}
      progress={null}
      refresh={() => {}}
      openRelated={() => () => {}}
    />,
  )
  expect(screen.getByText(/also an owner of this resource/)).toBeTruthy()
  expect(screen.getByText("Widgets is forbidden")).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", {
      name: "Could not check custom resources and 1 kind",
    }),
  )
  expect(
    screen.getByText("Custom resources: discovery is forbidden"),
  ).toBeTruthy()
})
