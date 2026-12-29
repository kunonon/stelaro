import { expect, it } from "vitest"
import {
  fillTemplate,
  linkApplies,
  linkKindOf,
  templateProblem,
} from "@/domain/link-template"

const values = {
  namespace: "shop",
  name: "web",
  labels: { "app.kubernetes.io/name": "web app?&#/@", empty: "" },
}

it("fills values URL-encoded", () => {
  expect(
    fillTemplate(
      "https://grafana.example.com/d?ns={namespace}&app={label:app.kubernetes.io/name}#{name}",
      values,
    ),
  ).toEqual({
    url: "https://grafana.example.com/d?ns=shop&app=web%20app%3F%26%23%2F%40#web",
  })
})

it("returns the names without filling when a value is missing", () => {
  const fill = (template: string) =>
    fillTemplate(`https://h.example/${template}`, values)
  expect(fill("{label:team}")).toEqual({ problem: "No label team" })
  expect(fill("{label:empty}")).toEqual({ problem: "No label empty" })
  expect(fill("{label:__proto__}")).toEqual({ problem: "No label __proto__" })
  expect(
    fillTemplate("https://h.example/{namespace}", {
      ...values,
      namespace: null,
    }),
  ).toEqual({ problem: "No namespace" })
})

it("cannot register templates that put values in the host, are not http, carry credentials or have unknown placeholders", () => {
  for (const template of [
    "javascript:alert(1)",
    "ftp://h.example/",
    "https:///path",
    "https://{name}.example.com/",
    "https://h.example{name}/",
    "https://h.example:{name}/",
    "https://user:pass@h.example/",
    "https://h.example/{uid}",
    "https://h.example/{name",
  ])
    expect(templateProblem(template), template).not.toBeNull()
  expect(templateProblem("https://h.example/{label:a/b}?n={name}")).toBeNull()
  // A template in hand-edited settings is not filled either.
  expect(fillTemplate("https://{name}.example/", values)).toHaveProperty(
    "problem",
  )
})

it("shows a link with empty kinds and contexts on everything", () => {
  const pod = { group: "", kind: "Pod" }
  expect(linkApplies({ kinds: [], contexts: [] }, pod, "prod")).toBe(true)
  expect(
    linkApplies({ kinds: ["/Pod"], contexts: ["prod"] }, pod, "prod"),
  ).toBe(true)
  expect(
    linkApplies({ kinds: ["apps/Deployment"], contexts: [] }, pod, ""),
  ).toBe(false)
  expect(linkApplies({ kinds: [], contexts: ["dev"] }, pod, "prod")).toBe(false)
})

it("writes kinds as group/Kind or as a built-in kind name", () => {
  expect(linkKindOf("deployment")).toBe("apps/Deployment")
  expect(linkKindOf("Pod")).toBe("/Pod")
  expect(linkKindOf("argoproj.io/Rollout")).toBe("argoproj.io/Rollout")
  expect(linkKindOf("Rollout")).toBeNull()
  // Built-in kinds are corrected to the matching form, even from lowercase or plural.
  expect(linkKindOf("apps/deployment")).toBe("apps/Deployment")
  expect(linkKindOf("apps/deployments")).toBe("apps/Deployment")
  expect(linkKindOf("core/Pod")).toBe("/Pod")
  // Forms that can never match are refused.
  expect(linkKindOf("v1/Pod")).toBeNull()
  expect(linkKindOf("v1beta1/Rollout")).toBeNull()
  expect(linkKindOf("argoproj.io/rollouts")).toBeNull()
})
