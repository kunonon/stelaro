import type { ReactNode } from "react"

// Reason for the color, added after the name on list and search rows. Text and border use the row
// color so that it is readable on colored rows.
export function RowNote({ children }: { children: ReactNode }) {
  return (
    <>
      {" "}
      <span className="ml-1 rounded-sm border border-current/40 px-1 text-xs">
        {children}
      </span>
    </>
  )
}
