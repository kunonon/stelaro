import { expect, test } from "vitest"
import {
  canOpen,
  type FolderEntry,
  foldersFirst,
  parentOf,
  pathIn,
  shownName,
} from "@/domain/container-folder"
import { podMounts } from "@/domain/pod-mounts"

const entry = (
  name: string,
  kind: FolderEntry["kind"],
  exact = true,
): FolderEntry => ({
  name,
  kind,
  size: null,
  modified: null,
  target: null,
  exact,
})

test("builds paths inside a folder and the parent folder", () => {
  expect(pathIn("/", "etc")).toBe("/etc")
  expect(pathIn("/var/log/", "a b\nc")).toBe("/var/log/a b\nc")
  expect(parentOf("/var/log/")).toBe("/var")
  expect(parentOf("/var")).toBe("/")
  expect(parentOf("/")).toBeNull()
})

test("shows names containing control characters in a visible one-line form", () => {
  expect(shownName("a\nb\tc\x1b[31m")).toBe("a\\nb\\tc\\x1b[31m")
  expect(shownName("ログ 1.txt")).toBe("ログ 1.txt")
})

test("lists folders first and does not let entries with an unknown original name be opened", () => {
  const sorted = foldersFirst([
    entry("a.log", "file"),
    entry("conf", "folder"),
    entry("now", "link"),
  ])
  expect(sorted.map(({ name }) => name)).toEqual(["conf", "a.log", "now"])
  expect(sorted.map(canOpen)).toEqual([true, false, true])
  expect(canOpen(entry("caf\ufffd", "folder", false))).toBe(false)
})

test("reads the container mount points and volume types from the Pod definition", () => {
  const pod = {
    spec: {
      containers: [
        {
          name: "app",
          volumeMounts: [
            { name: "data", mountPath: "/data", subPath: "web" },
            { name: "conf", mountPath: "/conf", readOnly: true },
            { name: "gone", mountPath: "/x" },
          ],
        },
        { name: "side", volumeMounts: [{ name: "data", mountPath: "/other" }] },
      ],
      volumes: [
        { name: "data", persistentVolumeClaim: { claimName: "web-data" } },
        { name: "conf", configMap: { name: "conf" } },
      ],
    },
  }
  expect(podMounts(pod, "app")).toEqual([
    {
      path: "/conf",
      volume: "conf (configMap)",
      readOnly: true,
      subPath: "",
    },
    {
      path: "/data",
      volume: "data (PersistentVolumeClaim web-data)",
      readOnly: false,
      subPath: "web",
    },
    { path: "/x", volume: "gone", readOnly: false, subPath: "" },
  ])
  expect(podMounts(pod, "none")).toEqual([])
})
