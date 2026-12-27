import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ResourceKindList } from "@/adapter/in/components/ResourceKindList"
import {
  groupByApiGroup,
  kindsFromDiscovery,
  RESOURCE_CATEGORIES,
  RESOURCE_KINDS,
} from "@/domain/resource"

afterEach(cleanup)

const found = (group: string, plural: string, kind: string) => ({
  group,
  version: "v1",
  plural,
  kind,
  namespaced: true,
  shortNames: [],
})

it("lists discovered kinds under headings per API group after the fixed categories, and they can be selected", () => {
  const groups = groupByApiGroup(
    kindsFromDiscovery(
      [
        found("cert-manager.io", "certificates", "Certificate"),
        found("", "serviceaccounts", "ServiceAccount"),
      ],
      RESOURCE_KINDS,
    ),
  )
  const onSelect = vi.fn()
  render(
    <ResourceKindList
      categories={RESOURCE_CATEGORIES}
      groups={groups}
      selected={groups[1].kinds[0]}
      onSelect={onSelect}
    />,
  )
  const headings = screen
    .getAllByRole("heading")
    .map((heading) => heading.textContent)
  expect(headings.slice(-3)).toEqual(["Cluster", "Core", "cert-manager.io"])
  const certificate = screen.getByRole("button", { name: "Certificate" })
  expect(certificate.getAttribute("aria-current")).toBe("page")
  fireEvent.click(screen.getByRole("button", { name: "ServiceAccount" }))
  expect(onSelect).toHaveBeenCalledWith(groups[0].kinds[0])
})

it("shows the reason and Retry at the end of the list when kinds could not be checked, and checks again when pressed", () => {
  const onRetry = vi.fn()
  const { rerender } = render(
    <ResourceKindList
      categories={RESOURCE_CATEGORIES}
      selected={null}
      onSelect={() => {}}
    />,
  )
  expect(screen.queryByRole("alert")).toBeNull()

  rerender(
    <ResourceKindList
      categories={RESOURCE_CATEGORIES}
      selected={null}
      onSelect={() => {}}
      discovery={{
        error: "Unauthorized",
        failed: [],
        onRetry,
        about: () => ({ label: "Why?", onSelect: () => {} }),
      }}
    />,
  )
  const alert = screen.getByRole("alert")
  expect(alert.textContent).toContain(
    "Could not check for Argo CD and other kinds: Unauthorized",
  )
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }))
  expect(onRetry).toHaveBeenCalledTimes(1)
})

it("when some groups could not be read, shows Argo CD by the name Argo CD and others by group name with the reason, and passes that group with Why?", () => {
  const onRetry = vi.fn()
  const onWhy = vi.fn()
  render(
    <ResourceKindList
      categories={RESOURCE_CATEGORIES}
      selected={null}
      onSelect={() => {}}
      discovery={{
        error: null,
        failed: [
          { groupVersion: "argoproj.io/v1alpha1", reason: "forbidden" },
          { groupVersion: "example.com/v1", reason: "service unavailable" },
          { groupVersion: "cert-manager.io/v1", reason: "timed out" },
        ],
        onRetry,
        about: (groupVersion) => ({
          label: "Why?",
          onSelect: () => onWhy(groupVersion),
        }),
      }}
    />,
  )
  const alert = screen.getByRole("alert")
  expect(
    Array.from(alert.querySelectorAll("p"), (line) => line.textContent),
  ).toEqual([
    "Could not check for Argo CD: forbidden Why?",
    "These API groups could not be read:",
    "example.com/v1 (service unavailable) Why?",
    "cert-manager.io/v1 (timed out) Why?",
  ])
  fireEvent.click(
    within(alert).getByRole("button", { name: "Why? cert-manager.io/v1" }),
  )
  expect(onWhy).toHaveBeenCalledWith("cert-manager.io/v1")
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }))
  expect(onRetry).toHaveBeenCalledTimes(1)
})

function Pinnable() {
  const [pinned, setPinned] = useState<string[]>(["/pods"])
  return (
    <ResourceKindList
      categories={RESOURCE_CATEGORIES}
      selected={null}
      onSelect={() => {}}
      pinned={pinned}
      onPinnedChange={setPinned}
    />
  )
}

it("can pin and reorder by right-click, shows why an item cannot be pressed, and moves focus to the changed kind", async () => {
  render(<Pinnable />)
  // Kinds listed under the Pinned heading.
  const section = () =>
    screen.getByRole("button", { name: "Pinned" }).closest("section")
  const pins = () =>
    [...(section()?.querySelectorAll("[data-kind]") ?? [])].map(
      (element) => element.textContent,
    )
  const choose = async (target: HTMLElement, name: RegExp) => {
    fireEvent.contextMenu(target)
    fireEvent.click(await screen.findByRole("menuitem", { name }))
  }

  await choose(screen.getByRole("button", { name: "Services" }), /^Pin/)
  await waitFor(() => expect(pins()).toEqual(["Pods", "Services"]))

  const pinnedPods = within(section() as HTMLElement).getByRole("button", {
    name: "Pods",
  })
  fireEvent.contextMenu(pinnedPods)
  const up = await screen.findByRole("menuitem", { name: /^Move up/ })
  expect(up.textContent).toContain("Already first.")
  fireEvent.click(screen.getByRole("menuitem", { name: /^Move down/ }))
  await waitFor(() => expect(pins()).toEqual(["Services", "Pods"]))
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(section() as HTMLElement).getByRole("button", { name: "Pods" }),
    ),
  )
  await choose(
    within(section() as HTMLElement).getByRole("button", { name: "Pods" }),
    /^Move up/,
  )
  await waitFor(() => expect(pins()).toEqual(["Pods", "Services"]))
})
