import { expect, it } from "vitest"
import {
  destinationText,
  parseDestination,
  portOfDestination,
} from "@/domain/destination"

// Compares destinations that were read as "text after discarding | path | port to use".
const read = (written: string) => {
  const parsed = parseDestination(written)
  if ("problem" in parsed) return "unreadable"
  const { destination } = parsed
  return [
    destinationText(destination, false),
    destination.path,
    portOfDestination(destination),
  ]
}

it.each([
  ["http://api:8080", ["http://api:8080", "", 8080]],
  ["  API.Shop:8080 ", ["api.shop:8080", "", 8080]],
  ["api", ["api", "", null]],
  [
    "https://shop.example.com/Cart?x=1#top",
    ["https://shop.example.com", "/Cart", 443],
  ],
  ["shop.example.com/a/b", ["shop.example.com", "/a/b", null]],
  ["[FD00::1]:80", ["[fd00::1]:80", "", 80]],
  ["fd00::1", ["[fd00::1]", "", null]],
  ["http://web/@vite/client", ["http://web", "/@vite/client", 80]],
  [
    "http://web:8080/login?mail=a@example.com",
    ["http://web:8080", "/login", 8080],
  ],
  ["10.43.0.10:53", ["10.43.0.10:53", "", 53]],
  [
    "jdbc:postgresql://db:5432/app",
    ["jdbc:postgresql://db:5432", "/app", 5432],
  ],
  ["api.shop.svc.cluster.local.", ["api.shop.svc.cluster.local.", "", null]],
])("reads %s", (written, expected) => {
  expect(read(written)).toEqual(expected)
})

it.each([
  "",
  "http://",
  "/only/path",
  "mongodb://a:1,b:2/db",
  "api:0",
  "api:70000",
  "dial tcp: lookup api",
  "https://[zz]:80",
  // The / in the password is not encoded. Where the credentials end cannot be determined.
  "postgres://user:12/secret@db:5432/app",
  "http://admin:12/ab@shop",
  "admin:12/a?b@shop",
  "http://admin:12?b@shop",
])("cannot read %s", (written) => {
  expect(read(written)).toBe("unreadable")
})

it("leaves no credentials, query or fragment in either the parsed value or the reason it cannot be read", () => {
  for (const written of [
    "postgres://user:s3cret@db:5432/app?password=s3cret#s3cret",
    "http://s3cret@api:8080/?token=s3cret",
    "http://a:s3cret@b@api/",
    "http://user:s3cret/@api:x",
    "redis://:s3cret/x@cache:6379",
  ])
    expect(JSON.stringify(parseDestination(written))).not.toContain("s3cret")
})
