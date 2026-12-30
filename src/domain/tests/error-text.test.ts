import { expect, test } from "vitest"
import { errorDetails, errorMessage, errorText } from "@/domain/error-text"

test("capitalizes a sentence that starts with a lowercase letter", () => {
  expect(errorText("local port 8080 is already in use")).toBe(
    "Local port 8080 is already in use",
  )
})

test("returns a sentence that starts with an uppercase letter unchanged", () => {
  expect(errorText("Fix the errors in the manifest first")).toBe(
    "Fix the errors in the manifest first",
  )
})

test("removes 'Error: ' from an Error and capitalizes the first letter", () => {
  expect(errorText(new Error("no browser"))).toBe("No browser")
})

test("also removes 'Error: ' prefixed to a string", () => {
  expect(errorText("Error: connection not found; reopen the tab")).toBe(
    "Connection not found; reopen the tab",
  )
})

test("does not capitalize a sentence that starts with a field path", () => {
  expect(errorText("spec.data: Invalid value")).toBe("spec.data: Invalid value")
  expect(errorText("metadata.resourceVersion is required to update")).toBe(
    "metadata.resourceVersion is required to update",
  )
  expect(errorText("items[0].name: Required value")).toBe(
    "items[0].name: Required value",
  )
  // A period ending a sentence is not treated as a path.
  expect(errorText("failed. try again")).toBe("Failed. try again")
})

test("keeps prefixes such as TypeError", () => {
  expect(errorText(new TypeError("x is not a function"))).toBe(
    "TypeError: x is not a function",
  )
})

test("returns an empty string unchanged", () => {
  expect(errorText("")).toBe("")
})

test("converts non-strings to strings", () => {
  expect(errorText(404)).toBe("404")
})

test("errorMessage removes only the leading 'Error: ' and does not capitalize", () => {
  expect(errorMessage(new Error("connection refused"))).toBe(
    "connection refused",
  )
  expect(errorMessage("pods is forbidden")).toBe("pods is forbidden")
})

test("keeps the original sentence of a dropped connection out of the reason and extractable separately", () => {
  const error =
    "The connection to the cluster closed unexpectedly\nDetails: failed to receive a WebSocket message: IO error"
  expect(errorMessage(error)).toBe(
    "The connection to the cluster closed unexpectedly",
  )
  expect(errorDetails(error)).toBe(
    "failed to receive a WebSocket message: IO error",
  )
  expect(errorDetails("connection refused")).toBe("")
  // A sentence returned by the API server is not trimmed even if it has a line of the same form.
  const denied = "denied by policy\nDetails: use a digest"
  expect(errorMessage(denied)).toBe(denied)
})
