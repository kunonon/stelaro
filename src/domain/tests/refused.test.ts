import { expect, it } from "vitest"
import { errorMessage, errorText } from "@/domain/error-text"
import { isExpired, isForbidden, RefusedError } from "@/domain/refused"

it("a rejection reason stringifies to the message only, and the code distinguishes 403 and 410", () => {
  const forbidden = new RefusedError(403, "pods is forbidden")
  expect(errorMessage(forbidden)).toBe("pods is forbidden")
  expect(errorText(forbidden)).toBe("Pods is forbidden")
  expect(isForbidden(forbidden)).toBe(true)
  expect(isExpired(forbidden)).toBe(false)
  expect(isExpired(new RefusedError(410, "too old"))).toBe(true)
  // A failure with an unknown code is not treated as rejected even if the text says forbidden.
  expect(isForbidden("pods is forbidden")).toBe(false)
  expect(isForbidden(new RefusedError(null, "connection refused"))).toBe(false)
})
