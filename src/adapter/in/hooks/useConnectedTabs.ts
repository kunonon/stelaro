import { createContext, use } from "react"
import type { ServerVersion } from "@/domain/server-version"
import type { WriteAccess } from "@/domain/write-access"

// One connected cluster tab. A ConnectedTabSelect option plus the connection ID to read from.
export interface ConnectedCluster {
  // Tab ID. Unchanged by reconnecting.
  id: string
  name: string
  // The writable scope. null if not read.
  access: WriteAccess | null
  connectionId: string
  // API server version. null if unknown.
  version?: ServerVersion | null
  // Number of successful Reconnects. If it advanced, the user and permissions may have changed.
  reconnects?: number
  // Whether the credentials are unusable and it is waiting for sign-in and reconnect
  signIn: boolean
}

// Connected cluster tabs (in tab order, not opening order). Distributed by App.
export const ConnectedTabsContext = createContext<readonly ConnectedCluster[]>(
  [],
)

// Used when choosing another tab's cluster as the read source from within the detail pane
export const useConnectedTabs = () => use(ConnectedTabsContext)
