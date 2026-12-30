import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { type ReactNode, useState } from "react"
import { afterEach, expect, it } from "vitest"
import { IssuanceSection } from "@/adapter/in/components/overview/IssuanceSection"
import { ReportsSection } from "@/adapter/in/components/overview/ReportsSection"
import { ScrapePathSection } from "@/adapter/in/components/overview/ScrapePathSection"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import {
  type SectionChoices,
  useSectionState,
} from "@/adapter/in/hooks/useSectionState"
import { certificateOf } from "@/domain/certificate-issuance"

afterEach(cleanup)

const read = { loading: false, readAt: 1, error: "" }
// Whether a section is open is determined by the value the detail pane distributes
function Pane({ children }: { children: ReactNode }) {
  const [choices, setChoices] = useState<SectionChoices>({})
  return (
    <SectionStateContext value={useSectionState(choices, setChoices)}>
      {children}
    </SectionStateContext>
  )
}
const created = "2026-12-01T00:00:00Z"

it("opening Reports shows the violation and vulnerability tables, and opening a row lists the vulnerabilities", () => {
  render(
    <ReportsSection
      {...read}
      apiError=""
      gaps={["Reports about the owner of Job/j were not checked."]}
      policy={{
        reports: [],
        findings: [
          {
            key: "f",
            target: "Deployment/web",
            policy: "require-limits",
            rule: "check-limits",
            result: "fail",
            severity: "high",
            message: "limits are required",
            created,
            updated: "",
          },
        ],
        summary: "1 problem in 1 report. 0 passed, 0 skipped.",
        notes: [],
      }}
      vulnerabilities={{
        lines: [
          {
            key: "v",
            target: "ReplicaSet/web-abc",
            container: "app",
            counts: { critical: 1, high: 0, medium: 0, low: 0, unknown: 0 },
            fixable: 1,
            created,
            updated: "",
            vulnerabilities: [
              {
                key: "0",
                id: "CVE-1",
                severity: "CRITICAL",
                package: "openssl",
                installed: "1",
                fixed: "2",
              },
            ],
          },
        ],
        summary: "",
        notes: [],
      }}
    />,
    { wrapper: Pane },
  )
  expect(screen.queryByText("require-limits")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Reports" }))
  const violations = within(
    screen.getByRole("region", { name: "Policy violations" }),
  )
  expect(violations.getByText("require-limits")).toBeTruthy()
  expect(violations.getByText("Reported on")).toBeTruthy()
  expect(violations.getByText("Deployment/web")).toBeTruthy()
  expect(screen.getByText(/owner of Job\/j were not checked/)).toBeTruthy()

  const scans = within(
    screen.getByRole("region", { name: "Vulnerability reports" }),
  )
  expect(screen.queryByText("CVE-1")).toBeNull()
  fireEvent.click(scans.getByRole("button", { expanded: false }))
  expect(screen.getByText("CVE-1")).toBeTruthy()
})

const NO_STAGES = { stages: [], stuck: null }

it("Scrape path states that collection is not verified even when the stages pass", () => {
  render(
    <ScrapePathSection {...read} path={NO_STAGES} openRelated={() => null} />,
  )
  expect(
    screen.getByText(/does not confirm that metrics were collected/),
  ).toBeTruthy()
})

it("Issuance shows the issuer and the number of consecutive failures", () => {
  render(
    <IssuanceSection
      {...read}
      certificate={certificateOf({
        spec: { issuerRef: { name: "le" } },
        status: { lastFailureTime: created, failedIssuanceAttempts: 2 },
      })}
      issuerType="acme"
      chain={NO_STAGES}
      openRelated={() => null}
    />,
  )
  expect(screen.getByText("Issuer: Issuer/le (ACME)")).toBeTruthy()
  expect(screen.getByText("2 failed attempts in a row")).toBeTruthy()
})
