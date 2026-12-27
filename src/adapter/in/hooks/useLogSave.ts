import { useState } from "react"
import { useTransferRun } from "@/adapter/in/hooks/useFileTransfer"
import type { LogSource } from "@/domain/log-sources"
import type { ClusterApi } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// What to export.
export interface LogSaveRequest {
  // Name of the open resource. Used for the folder name.
  name: string
  sources: readonly LogSource[]
  previous: boolean
  // Whether there are Pods not included because the Pod list was cut off at the limit.
  truncated: boolean
}

const pad = (value: number) => String(value).padStart(2, "0")

// Time put in the file name (the machine's time zone). Keeps exporting the same logs repeatedly
// from colliding with earlier names.
export const stamp = (now: Date) =>
  `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`

// Exporting the logs being read to files. Progress and cancellation use the same mechanism as
// Download in Files.
export function useLogSave(
  api: Pick<ClusterApi, "saveLogs">,
  desktop: Pick<DesktopApi, "pickDownloadFolder" | "revealPath">,
  connectionId: string,
) {
  const { state: transfer, run, cancel, reveal } = useTransferRun(desktop)
  const [asked, setAsked] = useState({ files: 0, truncated: false })
  return {
    status: transfer.status,
    bytes: transfer.bytes,
    path: transfer.path,
    error: transfer.error,
    // Reasons for what could not be read. One per line.
    failures: transfer.warning ? transfer.warning.split("\n") : [],
    // Number of files requested.
    files: asked.files,
    // Of those, the number done (including those that could not be read).
    done: transfer.files ?? 0,
    truncated: asked.truncated,
    cancel,
    reveal,
    save: ({ name, sources, previous, truncated }: LogSaveRequest) => {
      if (transfer.status === "running") return
      const several =
        new Set(sources.map(({ namespace }) => namespace)).size > 1
      const at = stamp(new Date())
      const suffix = previous ? "_previous" : ""
      // Pod and container names cannot contain _, so names do not collide.
      const files = sources.map(({ namespace, pod, uid, container }) => ({
        namespace,
        pod,
        uid: uid || null,
        container,
        file: `${several ? `${namespace}_` : ""}${pod}_${container}${suffix}.log`,
        label:
          sources.length > 1
            ? `${several ? `${namespace}/` : ""}${pod} ${container}`
            : "",
      }))
      const [only] = files
      const saved =
        files.length > 1
          ? `${name}-logs${suffix}-${at}`
          : only.file.replace(/\.log$/, `-${at}.log`)
      void run(
        "download",
        () =>
          desktop.pickDownloadFolder().then((path) => (path ? [path] : null)),
        (paths, onEvent) => {
          setAsked({ files: files.length, truncated })
          return api.saveLogs(
            connectionId,
            files,
            previous,
            paths[0],
            saved,
            onEvent,
          )
        },
      )
    },
  }
}

export type LogSave = ReturnType<typeof useLogSave>
