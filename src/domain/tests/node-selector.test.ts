import { expect, it } from "vitest"
import { nodeSelectorMatches, nodeSelectorText } from "@/domain/node-selector"

const node = {
  name: "n1",
  labels: { zone: "a", generation: "7" },
}
const terms = (...nodeSelectorTerms: object[]) => ({ nodeSelectorTerms })
const inZone = (...values: string[]) => ({
  key: "zone",
  operator: "In",
  values,
})

it("any one term matches, and within a term all conditions must be satisfied", () => {
  const other = { key: "disk", operator: "Exists" }
  expect(
    nodeSelectorMatches(
      terms(
        { matchExpressions: [inZone("b")] },
        { matchExpressions: [inZone("a")] },
      ),
      node,
    ),
  ).toBe(true)
  expect(
    nodeSelectorMatches(
      terms({ matchExpressions: [inZone("a"), other] }),
      node,
    ),
  ).toBe(false)
})

it("Gt and Lt compare only integers, and matchFields compares with the Node name", () => {
  const compare = (operator: string, value: string) =>
    nodeSelectorMatches(
      terms({
        matchExpressions: [{ key: "generation", operator, values: [value] }],
      }),
      node,
    )
  expect(compare("Gt", "6")).toBe(true)
  expect(compare("Gt", "7")).toBe(false)
  expect(compare("Lt", "10")).toBe(true)
  expect(compare("Lt", "x")).toBe(false)
  // Like strconv.ParseInt, accepts a leading + and not numbers beyond 64 bits.
  expect(compare("Gt", "+6")).toBe(true)
  expect(compare("Gt", "-6")).toBe(true)
  expect(compare("Lt", "9223372036854775807")).toBe(true)
  expect(compare("Lt", "9223372036854775808")).toBe(false)
  const named = (name: string) =>
    nodeSelectorMatches(
      terms({
        matchFields: [{ key: "metadata.name", operator: "In", values: [name] }],
      }),
      node,
    )
  expect(named("n1")).toBe(true)
  expect(named("n2")).toBe(false)
})

it("matches any Node without conditions, and an empty term matches no Node", () => {
  expect(nodeSelectorMatches(undefined, node)).toBe(true)
  expect(nodeSelectorMatches(null, node)).toBe(true)
  expect(nodeSelectorMatches(terms({}), node)).toBe(false)
  expect(nodeSelectorMatches(terms(), node)).toBe(false)
})

it("turns conditions into a one-line sentence", () => {
  expect(
    nodeSelectorText(
      terms(
        {
          matchExpressions: [
            inZone("a", "b"),
            { key: "generation", operator: "Gt", values: ["3"] },
          ],
        },
        { matchExpressions: [{ key: "disk", operator: "Exists" }] },
      ),
    ),
  ).toBe("zone in (a, b), generation > 3 or disk exists")
  expect(nodeSelectorText(undefined)).toBe("")
})
