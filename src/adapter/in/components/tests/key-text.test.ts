import { expect, it } from "vitest"
import { keyLabel, keyText } from "@/adapter/in/components/key-text"

it("the displayed text uses the OS way of writing keys", () => {
  expect(keyLabel("app.back", "linux")).toBe("Alt+←")
  expect(keyLabel("app.back", "macos")).toBe("⌘[")
  expect(keyText("app.back", "linux")).toBe("Alt+ArrowLeft")
})
