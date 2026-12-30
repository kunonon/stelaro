import { expect, it } from "vitest"
import {
  certificateWarning,
  coversHost,
  expiryText,
  periodText,
  validityOf,
} from "@/domain/certificate"
import { ingressCertificates } from "@/domain/ingress-routes"

const NOW = Date.parse("2026-12-23T00:00:00Z")
const until = (notAfter: string) => ({
  notBefore: "2026-01-01T00:00:00Z",
  notAfter,
})

it("splits the expiry at 30 days remaining", () => {
  expect(validityOf(until("2027-01-22T00:00:00Z"), NOW)).toBe("valid")
  expect(validityOf(until("2027-01-21T23:59:59Z"), NOW)).toBe("soon")
  expect(validityOf(until("2026-12-22T23:59:59Z"), NOW)).toBe("expired")
  expect(
    validityOf(
      { notBefore: "2026-12-24T00:00:00Z", notAfter: "2027-12-24T00:00:00Z" },
      NOW,
    ),
  ).toBe("notYet")
})

it("turns the length until expiry into a sentence", () => {
  expect(expiryText("2027-01-04T12:00:00Z", NOW)).toBe(
    "Expires soon, in 12 days",
  )
  expect(expiryText("2026-12-24T00:00:00Z", NOW)).toBe("Expires soon, in 1 day")
  expect(expiryText("2027-03-23T00:00:00Z", NOW)).toBe("Expires in 90 days")
  expect(expiryText("2026-12-22T12:00:00Z", NOW)).toBe(
    "Expired less than a day ago",
  )
  expect(expiryText("2026-12-20T00:00:00Z", NOW)).toBe("Expired 3 days ago")
})

it("the validity sentence shows the start if not yet valid, and the expiry otherwise", () => {
  const notAfter = "2027-12-24T00:00:00Z"
  expect(periodText({ notBefore: "2026-12-24T00:00:00Z", notAfter }, NOW)).toBe(
    "Not valid yet (from 2026-12-24 00:00:00 UTC)",
  )
  expect(periodText(until(notAfter), NOW)).toBe(
    "Expires in 366 days (2027-12-24 00:00:00 UTC)",
  )
})

it("applies a wildcard only to the first label", () => {
  const names = ["*.example.com", "Shop.test"]
  expect(
    [
      "a.example.com",
      "*.example.com",
      "shop.test",
      "example.com",
      "a.b.example.com",
      ".example.com",
      "localhost",
    ].map((host) => coversHost(names, host)),
  ).toEqual([true, true, true, false, false, false, false])
})

it("collects, per Ingress Secret, the names the certificate should include", () => {
  expect(
    ingressCertificates({
      spec: {
        tls: [
          { secretName: "shop", hosts: ["*.example.com"] },
          { secretName: "all" },
          { hosts: ["b.test"] },
        ],
        rules: [{ host: "a.example.com" }, { host: "b.test" }, {}],
      },
    }),
  ).toEqual([
    { secret: "shop", hosts: ["*.example.com", "a.example.com"] },
    { secret: "all", hosts: ["a.example.com", "b.test"] },
    { secret: "", hosts: ["b.test"] },
  ])
})

it("reports client certificates only when under 30 days remain or expired", () => {
  const now = Date.parse("2026-12-01T00:00:00Z")
  const of = (notAfter: string, notBefore = "2026-01-01T00:00:00Z") =>
    certificateWarning({ kind: "read", notBefore, notAfter }, now)
  expect(of("2026-12-31T00:00:00Z")).toBeNull()
  expect(of("2026-12-30T23:59:59Z")).toEqual({
    expired: false,
    text: "Client certificate expires soon, in 29 days",
  })
  expect(of("2026-11-30T00:00:00Z")).toEqual({
    expired: true,
    text: "Client certificate expired 1 day ago",
  })
  expect(of("2027-12-31T00:00:00Z", "2026-12-02T00:00:00Z")?.expired).toBe(
    false,
  )
  // If the expiry is unknown, do not say it has expired.
  expect(certificateWarning({ kind: "unread", reason: "x" }, now)).toBeNull()
  expect(certificateWarning(null, now)).toBeNull()
})
