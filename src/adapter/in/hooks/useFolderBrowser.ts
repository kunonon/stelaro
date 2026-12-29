import { useRef, useState } from "react"
import type { ContainerFolder } from "@/domain/container-folder"
import { errorMessage } from "@/domain/error-text"
import type { ClusterApi } from "@/port/cluster-api"

export interface FolderBrowse {
  // Which field it was opened for. upload is the destination folder, download is what to retrieve.
  purpose: "upload" | "download"
  container: string
  // The open folder. null means the first screen, which lists the mount points.
  path: string | null
  // Contents that were read. null while reading and when reading failed.
  folder: ContainerFolder | null
  loading: boolean
  error: string
}

// Browses the folders of a container. Reads only when the user opens a folder.
export function useFolderBrowser(
  api: Pick<ClusterApi, "listContainerFolder">,
  connectionId: string,
  pod: { namespace: string; name: string },
) {
  const [state, setState] = useState<FolderBrowse | null>(null)
  // The last request sent. Prevents a late result for a previously opened folder from showing.
  const latest = useRef(0)
  const show = (next: FolderBrowse | null) => {
    latest.current += 1
    setState(next)
  }
  const at = (purpose: FolderBrowse["purpose"], container: string) => ({
    purpose,
    container,
    path: null,
    folder: null,
    loading: false,
    error: "",
  })
  return {
    state,
    // Opens the first screen. Reads nothing.
    start: (purpose: FolderBrowse["purpose"], container: string) =>
      show(at(purpose, container)),
    close: () => show(null),
    // Opens a folder.
    open: async (path: string) => {
      if (state === null) return
      const next = { ...at(state.purpose, state.container), path }
      show({ ...next, loading: true })
      const mine = latest.current
      let result: Partial<FolderBrowse>
      try {
        result = {
          folder: await api.listContainerFolder(
            connectionId,
            {
              namespace: pod.namespace,
              pod: pod.name,
              container: state.container,
            },
            path,
          ),
        }
      } catch (cause) {
        result = { error: errorMessage(cause) }
      }
      if (latest.current === mine) setState({ ...next, ...result })
    },
  }
}

export type FolderBrowser = ReturnType<typeof useFolderBrowser>
