import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { StageList } from "@/adapter/in/components/overview/StageList"

afterEach(cleanup)

it("shows a stage's state in words as well as color, and indicates the stopped stage", () => {
  const stage = { text: "", notes: [], items: [] }
  render(
    <StageList
      label="Issuance"
      openRelated={() => null}
      stuck="order"
      stages={[
        { ...stage, id: "request", title: "CertificateRequest", state: "done" },
        { ...stage, id: "order", title: "Order", state: "waiting" },
        { ...stage, id: "challenge", title: "Challenge", state: "unknown" },
      ]}
    />,
  )
  const [first, second, third] = within(
    screen.getByRole("list", { name: "Issuance" }),
  ).getAllByRole("listitem")
  expect(first.textContent).toBe("CertificateRequestDone")
  expect(second.textContent).toBe("OrderWaitingStops here")
  expect(second.getAttribute("aria-current")).toBe("step")
  expect(third.textContent).toBe("ChallengeCan't tell")
})
