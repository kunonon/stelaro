import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ReactElement } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { RestartabilityResult } from "@/adapter/in/components/map/RestartabilityResult"
import { CheckSecretsButton } from "@/adapter/in/components/overview/CheckSecretsButton"
import { RbacFrame } from "@/adapter/in/components/rbac/RbacFrame"
import { ApiServiceTool } from "@/adapter/in/components/tools/ApiServiceTool"
import { IpOwnerTool } from "@/adapter/in/components/tools/IpOwnerTool"
import { MyAccessTool } from "@/adapter/in/components/tools/MyAccessTool"
import type { MyAccess } from "@/adapter/in/hooks/useMyAccess"

afterEach(cleanup)

const press = vi.fn()
const openRelated = () => null
const button = (name: string) => screen.getByRole("button", { name })
const scope = {
  ready: true,
  loading: true,
  readAt: 1,
  error: "",
  incomplete: false,
  checkError: "",
  check: () => {},
}

it.each<[string, string, string, ReactElement]>([
  [
    "Secret check",
    "Check Secrets",
    "Checking Secrets…",
    <CheckSecretsButton
      key="secrets"
      checking
      progress={{ done: 3, total: 12 }}
      onCheck={press}
    />,
  ],
  [
    "RBAC",
    "Refresh",
    "Reading again…",
    <RbacFrame
      key="rbac"
      note=""
      gaps={[]}
      loading
      ready
      readAt={1}
      onRefresh={press}
    >
      before
    </RbacFrame>,
  ],
  [
    "APIService",
    "Refresh",
    "Reading again…",
    <ApiServiceTool
      key="api"
      report={{ name: "v1.example.com", apiService: null } as never}
      error=""
      loading
      openRelated={openRelated}
      onRefresh={press}
    />,
  ],
  [
    "IP owner",
    "Check again",
    "Checking again…",
    <IpOwnerTool
      key="ip"
      found={{
        owners: [],
        finished: [],
        checked: [],
        partly: [],
        unchecked: [],
      }}
      error=""
      loading
      openRelated={openRelated}
      onRefresh={press}
    />,
  ],
  [
    "My Access",
    "Refresh",
    "Reading again…",
    <MyAccessTool
      key="access"
      access={
        {
          namespace: null,
          setNamespace: () => {},
          inside: scope,
          cluster: { ...scope, open: false, setOpen: () => {}, rows: [] },
          pods: [
            {
              id: "logs",
              answer: "unknown",
              asking: true,
              needs: "",
              note: "",
            },
          ],
          rows: [],
          refresh: press,
        } as unknown as MyAccess
      }
      namespaces={[]}
      onNamespacesNeeded={() => {}}
    />,
  ],
])(
  "while re-reading %s, the pressed button cannot be pressed twice and what is being done is shown",
  (_, name, text, element) => {
    press.mockClear()
    render(element)
    expect(screen.getByText(text).getAttribute("role")).toBe("status")
    expect(button(name).getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(button(name))
    expect(press).not.toHaveBeenCalled()
    // While still asking, do not write that it cannot be determined
    expect(screen.queryByText("Can't determine")).toBeNull()
  },
)

it("even when no search for the IP owner ever succeeded, the same button retries", () => {
  press.mockClear()
  render(
    <IpOwnerTool
      found={null}
      error="no"
      loading={false}
      openRelated={openRelated}
      onRefresh={press}
    />,
  )
  fireEvent.click(button("Check again"))
  expect(press).toHaveBeenCalledTimes(1)
})

it("the restartability check shows a count and Stop, and after stopping the same button retries", () => {
  const props = {
    result: null,
    readAt: null,
    error: "",
    onShow: () => {},
    run: vi.fn(),
    stop: vi.fn(),
  }
  const { rerender } = render(
    <RestartabilityResult
      {...props}
      loading
      stopped={false}
      progress={{ done: 34, total: 300 }}
    />,
  )
  screen.getByText("34 of 300")
  const stop = button("Stop")
  stop.focus()
  fireEvent.click(stop)
  expect(props.stop).toHaveBeenCalledTimes(1)
  rerender(
    <RestartabilityResult {...props} loading={false} stopped progress={null} />,
  )
  screen.getByText("Stopped before the check finished.")
  expect(document.activeElement).toBe(button("Check again"))
  fireEvent.click(button("Check again"))
  expect(props.run).toHaveBeenCalledTimes(1)
})
