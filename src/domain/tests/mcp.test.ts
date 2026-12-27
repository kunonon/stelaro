import { expect, it } from "vitest"
import { HIDDEN_TOKEN, mcpConfig, sharedText } from "@/domain/mcp"

it("in the config example, reduces the connection name to usable characters and puts the token in a header", () => {
  const url = "http://127.0.0.1:49200/mcp"
  const nameOf = (context: string) =>
    Object.keys(JSON.parse(mcpConfig({ url, token: "t" }, context)).mcpServers)
  expect(nameOf("arn:aws:eks:x/prod")).toEqual(["stelaro-arn-aws-eks-x-prod"])
  expect(nameOf("本番")).toEqual(["stelaro"])
  expect(
    JSON.parse(mcpConfig({ url, token: HIDDEN_TOKEN }, "dev")).mcpServers[
      "stelaro-dev"
    ],
  ).toEqual({
    type: "http",
    url,
    headers: { Authorization: "Bearer <token>" },
  })
})

it("adds only what was allowed to the sentence of what is shared", () => {
  expect(sharedText({ logs: false, values: false })).toBe(
    "Lists, resources, and events",
  )
  expect(sharedText({ logs: true, values: true })).toBe(
    "Lists, resources, and events, pod logs, ConfigMap and environment variable values",
  )
})
