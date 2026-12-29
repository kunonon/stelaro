import { describe, expect, it } from "vitest"
import {
  hideSecretValues,
  isSecretName,
  isSecretText,
} from "@/domain/secret-values"

const template = (container: object) => ({
  spec: { containers: [{ name: "app", ...container }] },
})
const env = (...entries: [string, string][]) =>
  template({ env: entries.map(([name, value]) => ({ name, value })) })
const valuesOf = (value: unknown) =>
  JSON.parse(JSON.stringify(value)).spec.containers[0].env.map(
    (entry: { value: string }) => entry.value,
  )

it("identifies secret-looking names, excluding names that point to locations or references", () => {
  for (const name of ["DB_PASSWORD", "DB_PASS", "apiKey", "GITHUB_TOKEN"])
    expect(isSecretName(name)).toBe(true)
  for (const name of ["PASSENGER_COUNT", "TOKEN_FILE", "SECRET_NAME", "HOST"])
    expect(isSecretName(name)).toBe(false)
})

it("treats URLs with user and password as secret regardless of name", () => {
  expect(isSecretText("postgres://app:p4ss@db:5432/shop")).toBe(true)
  for (const text of [
    "postgres://db:5432/shop",
    "https://example.com/a:b@c",
    "app:p4ss@db",
  ])
    expect(isSecretText(text)).toBe(false)
})

describe("the pair drawn in the diff", () => {
  it("masks equal values on both sides, and only marks changed ones on the after side", () => {
    const before = env(
      ["DB_PASSWORD", "one"],
      ["API_KEY", "same"],
      ["DATABASE_URL", "pg://a:one@db"],
      ["LOG_LEVEL", "info"],
    )
    const after = env(
      ["DB_PASSWORD", "two"],
      ["API_KEY", "same"],
      ["DATABASE_URL", "pg://a:two@db"],
      ["LOG_LEVEL", "debug"],
      ["NEW_TOKEN", "added"],
    )
    const [left, right] = hideSecretValues(before, after)
    expect(valuesOf(left)).toEqual(["<hidden>", "<hidden>", "<hidden>", "info"])
    expect(valuesOf(right)).toEqual([
      "<hidden, changed>",
      "<hidden>",
      "<hidden, changed>",
      "debug",
      "<hidden>",
    ])
    // The original values are not rewritten.
    expect(valuesOf(before)[0]).toBe("one")
    expect(valuesOf(after)[0]).toBe("two")
  })

  it("also masks authorization headers in probes and lifecycle", () => {
    const headers = (value: string) => ({
      httpGet: {
        path: "/",
        httpHeaders: [
          { name: "Authorization", value },
          { name: "Host", value: "web" },
        ],
      },
    })
    const [left, right] = hideSecretValues(
      template({
        livenessProbe: headers("Bearer one"),
        lifecycle: { preStop: headers("Bearer one") },
      }),
      template({
        livenessProbe: headers("Bearer two"),
        lifecycle: { preStop: headers("Bearer one") },
      }),
    )
    expect(JSON.stringify([left, right])).not.toContain("Bearer")
    expect(right).toEqual(
      template({
        livenessProbe: headers("<hidden, changed>"),
        lifecycle: { preStop: headers("<hidden>") },
      }),
    )
  })

  it("returns references, empty values and non-template values as is", () => {
    const reference = template({
      env: [
        { name: "DB_PASSWORD", valueFrom: { secretKeyRef: { name: "db" } } },
        { name: "API_KEY", value: "" },
      ],
    })
    expect(hideSecretValues(reference, undefined)).toEqual([
      reference,
      undefined,
    ])
  })
})
