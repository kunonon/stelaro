import { createContext } from "react"
import type { MissingPermission } from "@/domain/missing-permissions"
import type { Operation } from "@/domain/operation"
import type { OwnChange } from "@/domain/own-changes"

// The whole operation record. Records arrive on every request, so only the bottom panel reads it.
// wanted is the ID of the record requested to be shown from outside. A new value on every request.
export const OperationsContext = createContext<{
  operations: Operation[]
  error: string
  wanted: { id: number } | null
}>({ operations: [], error: "", wanted: null })

// The records that are changes from this app (the source of dividers inserted into logs). The same
// value is kept until changes are added or altered.
// show opens the Operation Log and selects that record.
export const OwnChangesContext = createContext<{
  changes: readonly OwnChange[]
  show: (id: number) => void
}>({ changes: [], show: () => {} })

// Missing permissions known from recorded 403s. The same value is kept until they increase or
// decrease.
// settle asks the API server and removes those found to be allowed.
export const MissingPermissionsContext = createContext<{
  missing: readonly MissingPermission[]
  settle: (allowed: readonly MissingPermission[]) => void
}>({ missing: [], settle: () => {} })
