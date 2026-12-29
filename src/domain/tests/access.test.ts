import { expect, it } from "vitest"
import {
  type AccessNeed,
  allOf,
  answerOf,
  connectAnswer,
  createNeed,
  decisionAnswer,
  deniedText,
  type OwnRules,
  podNeeds,
  questionOn,
} from "@/domain/access"
import { NAMESPACE_KIND, POD_KIND } from "@/domain/resource"

const rules = (
  list: [verbs: string[], resources: string[], names?: string[]][],
  incomplete = false,
): OwnRules => ({
  rules: list.map(([verbs, resources, resourceNames = []]) => ({
    verbs,
    apiGroups: [""],
    resources,
    resourceNames,
  })),
  incomplete,
})
const pods = (verb: string, name?: string) => ({
  verb,
  group: "",
  resource: "pods",
  name,
})
const version = (minor: string) => ({
  gitVersion: `v1.${minor}.0`,
  major: "1",
  minor,
})

it("allowed if in the rules, not otherwise. Undecided if absent from an incomplete answer", () => {
  const own = rules([[["get", "list"], ["pods"]]])
  expect(answerOf(own, pods("list"))).toBe("allowed")
  expect(answerOf(own, pods("delete"))).toBe("denied")
  const partial = { ...own, incomplete: true }
  expect(answerOf(partial, pods("list"))).toBe("allowed")
  expect(answerOf(partial, pods("delete"))).toBe("unknown")
})

it("a name-limited rule is partial only when no name is chosen, and decides by the name once known", () => {
  const own = rules([[["delete", "create"], ["pods"], ["web"]]])
  expect(answerOf(own, pods("delete"))).toBe("some")
  // Creation has no name, so a rule that limits names does not allow it.
  expect(answerOf(own, pods("create"))).toBe("denied")
  expect(answerOf(own, pods("delete", "web"))).toBe("allowed")
  expect(answerOf(own, pods("delete", "db"))).toBe("denied")
})

it("a not-allowed answer from a query whose evaluation failed is not treated as certain", () => {
  const decision = { allowed: false, reason: "", evaluationError: "" }
  expect(decisionAnswer(decision)).toBe("denied")
  expect(decisionAnswer({ ...decision, evaluationError: "timeout" })).toBe(
    "unknown",
  )
  expect(decisionAnswer({ ...decision, allowed: true })).toBe("allowed")
})

it("an action needing several permissions is impossible if even one is rejected", () => {
  expect(allOf(["allowed", "unknown", "denied"])).toBe("denied")
  expect(allOf(["allowed", "some", "unknown"])).toBe("unknown")
  expect(allOf(["allowed", "some"])).toBe("some")
  expect(allOf(["allowed"])).toBe("allowed")
})

it("actions connecting to a Pod also check create only from 1.35 or when the version is unknown", () => {
  const exec = { verb: "get", subresource: "exec" }
  expect(createNeed(exec, version("34"))).toBeNull()
  expect(createNeed(exec, version("35+"))).toEqual({ ...exec, verb: "create" })
  expect(createNeed(exec, null)).toEqual({ ...exec, verb: "create" })
  expect(createNeed({ verb: "get", subresource: "log" }, null)).toBeNull()
})

it("Shell is impossible without get. Undecided when only create is missing", () => {
  const ask = (own: OwnRules) => (need: AccessNeed) =>
    answerOf(own, { ...pods(need.verb), subresource: need.subresource })
  const get = rules([[["get"], ["pods/exec"]]])
  const shell = podNeeds("shell")
  expect(connectAnswer(shell, version("37"), ask(rules([])))).toBe("denied")
  expect(connectAnswer(shell, version("37"), ask(get))).toBe("unknown")
  expect(connectAnswer(shell, version("34"), ask(get))).toBe("allowed")
  expect(
    connectAnswer(
      shell,
      version("37"),
      ask(rules([[["get", "create"], ["pods/exec"]]])),
    ),
  ).toBe("allowed")
})

it("Debug needs both the permission to add a container and the permission to connect", () => {
  const ask = (own: OwnRules) => (need: AccessNeed) =>
    answerOf(own, { ...pods(need.verb), subresource: need.subresource })
  const attach = rules([[["get", "create"], ["pods/attach"]]])
  expect(connectAnswer(podNeeds("debug"), null, ask(attach))).toBe("denied")
})

it("actions on a Namespace itself are asked as actions inside that namespace", () => {
  expect(
    questionOn(
      { kind: NAMESPACE_KIND, namespace: null, name: "shop" },
      { verb: "delete" },
    ),
  ).toEqual({
    verb: "delete",
    group: "",
    resource: "namespaces",
    namespace: "shop",
    name: "shop",
  })
  expect(
    deniedText(
      questionOn(
        { kind: POD_KIND, namespace: "shop", name: "web" },
        { verb: "get", subresource: "exec" },
      ),
    ),
  ).toBe("You are not allowed to get pods/exec in namespace shop.")
})
