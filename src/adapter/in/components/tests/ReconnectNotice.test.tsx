import { render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { ConnectFailureNotice } from "@/adapter/in/components/ConnectFailureNotice"
import { ReconnectNotice } from "@/adapter/in/components/ReconnectNotice"
import { connectFailureOf, NO_OUTPUT } from "@/domain/connect-failure"

it("only the reconnect band says that changed settings need a new tab", () => {
  const failure = {
    ...connectFailureOf("invalid peer certificate"),
    stage: "tls" as const,
    cause: { kind: "unknownIssuer" as const },
  }
  const shared = {
    certificate: null,
    now: 0,
    link: {
      question: null,
      notice: "",
      request: vi.fn(),
      cancel: vi.fn(),
      confirm: vi.fn(),
    },
  }
  const { unmount } = render(
    <ConnectFailureNotice failure={failure} {...shared} />,
  )
  screen.getByText(/Check certificate-authority/)
  expect(screen.queryByText(/open a new tab to connect/)).toBeNull()
  unmount()

  render(
    <ReconnectNotice
      reconnect={{
        pending: false,
        error: failure,
        output: NO_OUTPUT,
        count: 0,
      }}
      onCancel={vi.fn()}
      onDismiss={vi.fn()}
      focusReconnect={vi.fn()}
      {...shared}
    />,
  )
  screen.getByText(/open a new tab to connect/)
})
