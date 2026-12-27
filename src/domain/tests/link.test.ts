import { expect, test } from "vitest"
import { splitLinks, webUrl, wholeUrl, withoutCredentials } from "@/domain/link"

test("returns http and https URLs in full", () => {
  expect(webUrl("https://example.com/a?b=c#d")).toBe(
    "https://example.com/a?b=c#d",
  )
  expect(webUrl("http://127.0.0.1:8080/")).toBe("http://127.0.0.1:8080/")
})

test("does not open other forms or things that cannot be read as a URL", () => {
  for (const text of [
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    " javascript:alert(1)",
    "java\nscript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,<script>alert(1)</script>",
    "mailto:a@example.com",
    "ftp://example.com/",
    "vscode://file/etc/passwd",
    "blob:https://example.com/1",
    "example.com",
    "//example.com/",
    "https://",
    "https://exa mple.com/",
    "",
  ])
    expect(webUrl(text), text).toBeNull()
})

test("removes credentials", () => {
  expect(webUrl("https://user:pass@example.com/a")).toBe(
    "https://example.com/a",
  )
  expect(webUrl("https://token@example.com/")).toBe("https://example.com/")
  // For a destination that differs from its appearance, only the destination remains.
  expect(webUrl("https://github.com@evil.example/login")).toBe(
    "https://evil.example/login",
  )
})

test("rewrites hard-to-distinguish characters into a form that shows the destination", () => {
  // The "а" is a Cyrillic letter.
  expect(webUrl("https://аpple.com/")).toMatch(/^https:\/\/xn--/)
  // A control character that displays the characters in reverse order.
  expect(webUrl("https://example.com/\u202Egpj.exe")).toBe(
    "https://example.com/%E2%80%AEgpj.exe",
  )
})

test("splits a sentence into URLs and the rest, and does not link trailing punctuation and brackets, color codes or unopenable URLs", () => {
  const linksIn = (text: string) => {
    const parts = splitLinks(text)
    expect(parts.map((part) => part.text).join("")).toBe(text)
    return parts.filter((part) => part.link).map((part) => part.text)
  }
  expect(
    linksIn("Open https://a.example/x?y=1&z=2 (or http://b.example)."),
  ).toEqual(["https://a.example/x?y=1&z=2", "http://b.example"])
  expect(linksIn("\u001b[4mhttps://a.example\u001b[0m")).toEqual([
    "https://a.example",
  ])
  expect(linksIn("ftp://a.example https:// file:///etc")).toEqual([])
})

test("links only values that are entirely an http or https URL", () => {
  expect(wholeUrl(" https://wiki.example.com/a?b=1 ")).toBe(
    "https://wiki.example.com/a?b=1",
  )
  for (const value of [
    "see https://wiki.example.com",
    "https://a.example|Docs",
    "https://a.example https://b.example",
    "javascript:alert(1)",
    "ftp://a.example",
    "a.example",
    "",
  ])
    expect(wholeUrl(value), value).toBeNull()
})

test("returns the URL without credentials, and returns non-URLs unchanged", () => {
  expect(withoutCredentials("https://user:pass@h.example/r.git")).toBe(
    "https://h.example/r.git",
  )
  expect(withoutCredentials("https://token@h.example/r")).toBe(
    "https://h.example/r",
  )
  // The ssh user name is kept because it is needed to connect.
  expect(withoutCredentials("ssh://git@h.example/r")).toBe(
    "ssh://git@h.example/r",
  )
  expect(withoutCredentials("ssh://git:pass@h.example/r")).toBe(
    "ssh://git@h.example/r",
  )
  expect(withoutCredentials("git@h.example:org/r.git")).toBe(
    "git@h.example:org/r.git",
  )
})
