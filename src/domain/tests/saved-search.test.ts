import { expect, it } from "vitest"
import {
  applySavedSearch,
  isPlainSearch,
  isRememberable,
  removeSearch,
  renameSearch,
  saveSearch,
} from "@/domain/saved-search"

it("if the recalled search has no namespace=, keeps the current namespace= term", () => {
  expect(applySavedSearch("name=web", "kind=Pod namespace=shop ")).toContain(
    "namespace=shop",
  )
  // If written in the saved one, use that.
  expect(
    applySavedSearch("kind=Pod namespace=kube-system", "namespace=shop "),
  ).toBe("kind=Pod namespace=kube-system ")
  expect(applySavedSearch("name=web", "kind=Pod ")).toBe("name=web ")
})

it("a search without conditions is empty or complete with only kind and namespace", () => {
  expect(isPlainSearch("")).toBe(true)
  expect(isPlainSearch("kind=Pod namespace=shop ")).toBe(true)
  expect(isPlainSearch("kind=Pod namespace=shop")).toBe(false)
  expect(isPlainSearch("kind=Pod web ")).toBe(false)
})

it("does not remember kubectl commands or tokens", () => {
  expect(isRememberable("kind=Pod name=kubectl-proxy")).toBe(true)
  expect(isRememberable("kubectl get pod web-0")).toBe(false)
  expect(isRememberable("$ kubectl --token=abc get pods")).toBe(false)
  expect(isRememberable("x --password abc")).toBe(false)
})

it("replaces a saved entry of the same name, and does not rename to another search's name", () => {
  const list = [
    { name: "a", query: "1" },
    { name: "b", query: "2" },
  ]
  expect(saveSearch(list, { name: "a", query: "3" })).toEqual([
    { name: "a", query: "3" },
    { name: "b", query: "2" },
  ])
  expect(renameSearch(list, "a", "b")).toBe(list)
  expect(renameSearch(list, "a", "")).toBe(list)
  expect(renameSearch(list, "a", "c")[0]).toEqual({ name: "c", query: "1" })
  expect(removeSearch(list, "a")).toEqual([{ name: "b", query: "2" }])
})
