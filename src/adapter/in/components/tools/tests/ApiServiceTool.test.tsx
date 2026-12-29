import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ApiServiceTool } from "@/adapter/in/components/tools/ApiServiceTool"
import { apiServiceOf } from "@/domain/api-service"

afterEach(cleanup)

it("says it is unreachable from the API server only when Available is False", () => {
  for (const [status, said] of [
    ["False", true],
    ["Unknown", false],
    [null, false],
  ] as const) {
    render(
      <ApiServiceTool
        report={{
          name: "v1.example.com",
          apiService: apiServiceOf({
            spec: { service: { namespace: "shop", name: "api", port: 443 } },
            status: {
              conditions: status ? [{ type: "Available", status }] : [],
            },
          }),
          backend: {
            service: {
              group: "",
              kind: "Service",
              namespace: "shop",
              name: "api",
            },
            state: "found",
            reason: "",
            ready: 1,
            nodes: [],
            endpoints: null,
          },
        }}
        error=""
        loading={false}
        openRelated={() => null}
        onRefresh={() => {}}
      />,
    )
    expect(screen.queryByText(/does not reach them/) !== null).toBe(said)
    cleanup()
  }
})
