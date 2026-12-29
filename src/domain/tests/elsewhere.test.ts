import { expect, it } from "vitest"
import {
  groupedKind,
  placeLabel,
  problemOf,
  problemOfCause,
  problemText,
  sameKindIn,
} from "@/domain/elsewhere"
import { RefusedError } from "@/domain/refused"
import { APPLICATION_KIND, NODE_KIND, POD_KIND } from "@/domain/resource"

it("gives separate sentences for authentication, permission, absence and communication failures", () => {
  const texts = [
    problemOf(401, "Unauthorized"),
    problemOf(403, "forbidden by RBAC"),
    problemOf(404, "not found"),
    problemOf(null, "timed out"),
    { kind: "unserved" as const, what: "apps/v1 Deployment" },
  ].map((problem) =>
    problemText(problem, "Deployment web in namespace shop", "staging"),
  )
  expect(texts).toEqual([
    "Sign in and reconnect in the tab staging.",
    "Not allowed to read Deployment web in namespace shop in staging: forbidden by RBAC",
    "There is no Deployment web in namespace shop in staging.",
    "Could not read Deployment web in namespace shop in staging: timed out",
    "staging does not serve apps/v1 Deployment.",
  ])
})

it("does not say something is missing for a failure without a code", () => {
  expect(problemOfCause(new RefusedError(null, "404 page not found"))).toEqual({
    kind: "failed",
    reason: "404 page not found",
  })
  expect(problemOfCause("connection not found").kind).toBe("failed")
})

it("how places and kinds are written", () => {
  expect(placeLabel({ kind: POD_KIND, namespace: "shop", name: "web" })).toBe(
    "Pod web in namespace shop",
  )
  expect(placeLabel({ kind: NODE_KIND, namespace: null, name: "n1" })).toBe(
    "Node n1",
  )
  expect(groupedKind(APPLICATION_KIND)).toBe("Application (argoproj.io)")
})

it("looks up the same kind by group and kind, regardless of the version", () => {
  const newer = { ...APPLICATION_KIND, version: "v2" }
  expect(sameKindIn([POD_KIND, newer], APPLICATION_KIND)).toBe(newer)
  expect(sameKindIn([POD_KIND], APPLICATION_KIND)).toBeNull()
})
