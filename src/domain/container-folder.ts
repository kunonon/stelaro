// The contents of a container folder and paths within it.

export interface FolderEntry {
  name: string
  // other means devices, sockets and unknown types.
  kind: "folder" | "file" | "link" | "other"
  // Size in bytes. null for non-files and ones that could not be read.
  size: number | null
  // Modification date and time, as the text ls printed in the container's time zone.
  modified: string | null
  // The link target.
  target: string | null
  // Whether name is the original name. Non-UTF-8 names have characters replaced and cannot be used
  // in paths.
  exact: boolean
}

export type ContainerFolder =
  | {
      kind: "listed"
      entries: FolderEntry[]
      // Whether the rest was not read because the limit was exceeded.
      truncated: boolean
      // Whether the detailed form could not be read and only names and folder-or-not were read.
      namesOnly: boolean
      // The reason part could not be read.
      note: string | null
    }
  // The container has no ls.
  | { kind: "noLs" }
  // Not a folder (a place where a file is mounted directly, a link pointing to a file).
  | { kind: "notDirectory" }

// The path of a name inside a folder.
export const pathIn = (folder: string, name: string): string =>
  `${folder.replace(/\/+$/, "")}/${name}`

// The parent folder. null if at the top.
export function parentOf(path: string): string | null {
  const trimmed = path.replace(/\/+$/, "")
  if (trimmed === "") return null
  return trimmed.slice(0, trimmed.lastIndexOf("/")) || "/"
}

// Folders first, each group keeping ls order (name order).
export const foldersFirst = (
  entries: readonly FolderEntry[],
): FolderEntry[] => [
  ...entries.filter(({ kind }) => kind === "folder"),
  ...entries.filter(({ kind }) => kind !== "folder"),
]

const ESCAPES: Record<string, string> = {
  "\n": "\\n",
  "\t": "\\t",
  "\r": "\\r",
}

// The form that shows a name on one line. Control characters such as line breaks are shown like \n
// or \x1b (paths use the original name).
export const shownName = (name: string): string =>
  name.replace(
    /\p{Cc}/gu,
    (character) =>
      ESCAPES[character] ??
      `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`,
  )

// Whether it can be opened. Whether a link target is a folder is unknown until opened.
export const canOpen = ({ kind, exact }: FolderEntry): boolean =>
  exact && (kind === "folder" || kind === "link")

// Whether there are names containing ?. Some ls versions replace undisplayable characters with ?,
// so they may differ from the original name.
export const mayBeReplaced = (entries: readonly FolderEntry[]): boolean =>
  entries.some(({ name }) => name.includes("?"))
