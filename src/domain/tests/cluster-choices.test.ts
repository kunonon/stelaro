import { expect, it } from "vitest"
import type { ClusterContext } from "@/domain/cluster"
import {
  awsCommand,
  choicesOf,
  hasWords,
  overlapText,
} from "@/domain/cluster-choices"

const context = (name: string, server: string): ClusterContext => ({
  name,
  server,
  current: false,
  command: null,
})

it("splits same-named contexts from different files into candidates, keeping the first within one file", () => {
  const list = {
    contexts: [
      context("admin", "https://first"),
      context("admin", "https://second"),
    ],
    missing: null,
    skipped: [],
    seal: "seal",
  }
  const [a, ...rest] = choicesOf(list, { kind: "file", path: "/k/a" }, "a")
  expect(rest).toEqual([])
  expect(a).toMatchObject({ seal: "seal", file: "a" })
  expect(a.context.server).toBe("https://first")
  const [b] = choicesOf(list, { kind: "file", path: "/k/b" }, "b")
  expect(b.id).not.toBe(a.id)
})

it("keeps only those containing all space-separated words, case-insensitively", () => {
  const texts = ["shop-prod", "arn:aws:eks:eu-west-1:1:cluster/shop-prod"]
  for (const query of ["", "  ", "PROD", "eu-west shop", " prod  arn "])
    expect(hasWords(query, texts), query).toBe(true)
  for (const query of ["dev", "shop dev"])
    expect(hasWords(query, texts), query).toBe(false)
})

it("the overlap sentence writes the file used and the file discarded", () => {
  expect(
    overlapText({
      kind: "user",
      name: "kubernetes-admin",
      used: "/home/me/.kube/a.yaml",
      ignored: ["/home/me/.kube/b.yaml", "/c"],
    }),
  ).toBe(
    'User "kubernetes-admin" is defined differently in 3 files. Using /home/me/.kube/a.yaml; ignored /home/me/.kube/b.yaml, /c',
  )
})

it("the profile is put before the command with the same quoting as Rust's record", () => {
  expect(awsCommand("dev", "aws eks")).toBe("AWS_PROFILE=dev aws eks")
  expect(awsCommand("it's me", "aws")).toBe("AWS_PROFILE='it'\\''s me' aws")
})
