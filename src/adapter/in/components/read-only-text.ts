import { createContext } from "react"
import { READ_ONLY_REASON } from "@/domain/write-access"

export { READ_ONLY_REASON }

// Why cluster-changing operations cannot be pressed. Every button inside the enclosure disabled by
// readOnly shows this text.
// When the writable scope is one namespace, it is replaced by the reason that the target is out of
// scope.
// Used only where the target inside the enclosure is one (detail pane, New on a list), not on list
// rows with mixed namespaces.
export const LockReasonContext = createContext(READ_ONLY_REASON)
