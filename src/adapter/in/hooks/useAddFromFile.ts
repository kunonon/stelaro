import { useState } from "react"
import { summarize } from "@/adapter/in/hooks/useCertificates"
import { useRead } from "@/adapter/in/hooks/useRead"
import { decodeBase64 } from "@/domain/base64"
import type { CertificateSummary } from "@/domain/certificate"
import { editData, fieldOfFile } from "@/domain/data-edit"
import {
  type DataField,
  type DataKind,
  dataEntries,
  dataKeyProblem,
  dataKindOf,
  dataSize,
  dataSizeProblem,
  TLS_CERTIFICATE,
  TLS_KEY,
  TLS_TYPE,
} from "@/domain/data-entries"
import { errorText } from "@/domain/error-text"
import { isRecord } from "@/domain/json"
import type { ClusterApi } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

interface ChosenFile {
  path: string
  // The candidate key, which can be rewritten. Initially the file name.
  key: string
  // Content (base64) and its bytes. null if unreadable.
  content: string | null
  bytes: Uint8Array | null
  error: string
}

// One key to add
export interface AddedKey {
  path: string
  key: string
  size: number
  field: DataField
  // Error in the key name. Empty if correct.
  problem: string
  // Whether the same key already exists. If so, it cannot be added until the user chooses to
  // replace.
  exists: boolean
  replace: boolean
}

export interface AddFromFileView {
  kind: DataKind
  files: readonly { path: string; error: string }[]
  // Whether to add in the TLS shape. Why it cannot be chosen is in tlsBlocked (null if it can). A
  // ConfigMap cannot choose a shape.
  tls: boolean
  tlsBlocked: string | null
  certificatePath: string
  keyPath: string
  summary: CertificateSummary | null
  summaryError: string
  keys: readonly AddedKey[]
  // Total size of values after adding
  total: number
  // Why it cannot be added. null if it can.
  blocked: string | null
  // Why reading or adding failed
  error: string
  onForm: (tls: boolean) => void
  onPair: (part: "certificate" | "key", path: string) => void
  onKey: (path: string, key: string) => void
  onReplace: (key: string, replace: boolean) => void
  onRemove: (path: string) => void
  onChoose: () => void
  onAdd: () => void
  onClose: () => void
}

interface Opened {
  files: ChosenFile[]
  tls: boolean
  certificatePath: string
  keyPath: string
  replace: ReadonlySet<string>
  error: string
}

const NOTHING: Opened = {
  files: [],
  tls: false,
  certificatePath: "",
  keyPath: "",
  replace: new Set(),
  error: "",
}

// Adds the content of the chosen file to the body of a ConfigMap or Secret. It only adds; it does
// not save.
// The body is changed through the same draft as when typed.
export function useAddFromFile(
  api: Pick<ClusterApi, "summarizeCertificate">,
  desktop: Pick<DesktopApi, "pickUploadFiles" | "readDataFiles">,
  {
    editor,
    kind: paneKind,
    creating,
    locked,
  }: {
    editor: {
      text: string
      value: unknown
      source: unknown
      hidden: boolean
      busy: unknown
      edit: (
        change: (text: string) => { text: string } | { error: string },
      ) => string
    }
    // The kind at the time the pane opened. Used instead while the body has a syntax error.
    kind: DataKind | null
    creating: boolean
    // Why it cannot be changed from this connection. null if it can.
    locked: string | null
  },
) {
  const [opened, setOpened] = useState<Opened | null>(null)
  const [reading, setReading] = useState(false)
  // The notice of the add result. Not shown if the body changed afterwards.
  const [added, setAdded] = useState<{ note: string; text: string } | null>(
    null,
  )
  const { value } = editor
  const kind = value === null ? paneKind : dataKindOf(value)

  const choose = async () => {
    if (reading) return
    setReading(true)
    const change = (next: (before: Opened) => Opened) =>
      setOpened((before) => next(before ?? NOTHING))
    try {
      const paths = await desktop.pickUploadFiles()
      if (!paths || paths.length === 0) return
      const read = (await desktop.readDataFiles(paths)).map(
        ({ path, name, content, error }): ChosenFile => ({
          path,
          key: name,
          content,
          bytes: content === null ? null : decodeBase64(content),
          error: error ?? "",
        }),
      )
      change((before) => {
        const files = [
          // A file chosen again is replaced with the re-read content
          ...before.files.filter(({ path }) => !paths.includes(path)),
          ...read,
        ]
        const partOf = (
          path: string,
          ...marks: ((pem: string) => boolean)[]
        ) =>
          path !== "" && files.some((file) => file.path === path)
            ? path
            : (marks
                .map((mark) =>
                  files.find(({ bytes }) => bytes && mark(pemText(bytes))),
                )
                .find((file) => file !== undefined)?.path ?? "")
        return {
          ...before,
          files,
          certificatePath: partOf(
            before.certificatePath,
            // A file that also contains a private key is chosen only when there is no other, and
            // then the reason it cannot be added is shown
            (pem) => hasCertificate(pem) && !hasPrivateKey(pem),
            hasCertificate,
          ),
          keyPath: partOf(before.keyPath, hasPrivateKey),
          error: "",
        }
      })
    } catch (cause) {
      const error = `Could not read the files: ${errorText(cause)}`
      change((before) => ({ ...before, error }))
    } finally {
      setReading(false)
    }
  }

  const immutable =
    !creating && isRecord(editor.source) && editor.source.immutable === true
  const disabled =
    locked ??
    (immutable
      ? `This ${kind ?? "resource"} is immutable. Its values cannot be changed.`
      : editor.hidden
        ? "Reveal the values in YAML first"
        : value === null
          ? "Fix the errors in the manifest first"
          : null)

  const type = isRecord(value) ? value.type : undefined
  const tlsBlocked =
    creating || type === TLS_TYPE
      ? null
      : `The type of an existing Secret cannot be changed to ${TLS_TYPE}`
  const state = opened ?? NOTHING
  const tls = kind === "Secret" && tlsBlocked === null && state.tls
  const fileAt = (path: string) =>
    state.files.find((file) => file.path === path && file.bytes !== null)
  const certificate = fileAt(state.certificatePath)
  const privateKey = fileAt(state.keyPath)
  const pair = useRead(
    tls && certificate?.content
      ? () =>
          summarize(api, certificate.content ?? "", privateKey?.content ?? null)
      : null,
    {
      key: JSON.stringify([certificate?.content, privateKey?.content]),
      every: "open",
    },
  )

  const parts = tls
    ? [
        ...(certificate ? [{ ...certificate, key: TLS_CERTIFICATE }] : []),
        ...(privateKey ? [{ ...privateKey, key: TLS_KEY }] : []),
      ]
    : state.files
  const existing = new Map(
    dataEntries(value).map((entry) => [entry.key, entry]),
  )
  const edits = parts.flatMap(({ path, key, bytes }) =>
    bytes ? [{ path, key, bytes }] : [],
  )
  const keys = edits.map(
    ({ path, key, bytes }): AddedKey => ({
      path,
      key,
      size: bytes.length,
      field: fieldOfFile(kind ?? "ConfigMap", bytes),
      problem:
        dataKeyProblem(key) ||
        (edits.some((other) => other.path !== path && other.key === key)
          ? "Another file has the same key"
          : ""),
      exists: existing.has(key),
      replace: state.replace.has(key),
    }),
  )
  const total = keys.reduce((sum, { key, size }) => {
    const old = existing.get(key)
    return sum + size - (old ? (old.size ?? old.raw.length) : 0)
  }, dataSize(value))
  const unpaired = !tls
    ? null
    : !certificate || !privateKey
      ? "Choose a certificate file and a private key file"
      : certificate.bytes && hasPrivateKey(pemText(certificate.bytes))
        ? `The certificate file also contains a private key, which would be added to ${TLS_CERTIFICATE}. Choose a file that has only certificates`
        : pair.error
          ? pair.error
          : !pair.value
            ? "Checking the certificate…"
            : pair.value.summary.key.kind === "mismatch"
              ? "The private key does not match the certificate"
              : null
  const blocked =
    disabled ??
    unpaired ??
    (keys.length === 0
      ? "Choose a file that can be read"
      : keys.some(({ problem }) => problem !== "")
        ? "Fix the keys first"
        : keys.some(({ exists, replace }) => exists && !replace)
          ? "Select Replace for each key that already exists, or change the key"
          : (kind && dataSizeProblem(kind, total)) || null)

  const patch = (changes: Partial<Opened>) =>
    setOpened((before) => before && { ...before, error: "", ...changes })
  const view: AddFromFileView | null = opened &&
    kind && {
      kind,
      files: state.files.map(({ path, error }) => ({ path, error })),
      tls,
      tlsBlocked,
      certificatePath: certificate?.path ?? "",
      keyPath: privateKey?.path ?? "",
      summary: pair.value?.summary ?? null,
      summaryError: pair.error,
      keys,
      total,
      blocked,
      error: state.error,
      onForm: (tls) => patch({ tls }),
      onPair: (part, path) =>
        patch(
          part === "certificate"
            ? { certificatePath: path }
            : { keyPath: path },
        ),
      onKey: (path, key) =>
        patch({
          files: state.files.map((file) =>
            file.path === path ? { ...file, key } : file,
          ),
        }),
      onReplace: (key, replace) => {
        const next = new Set(state.replace)
        if (replace) next.add(key)
        else next.delete(key)
        patch({ replace: next })
      },
      onRemove: (path) =>
        patch({ files: state.files.filter((file) => file.path !== path) }),
      onChoose: () => void choose(),
      onAdd: () => {
        if (blocked !== null) return
        let text = ""
        const error = editor.edit((body) => {
          const result = editData(
            body,
            edits.map(({ key, bytes }) => ({ key, bytes })),
            tls && creating ? TLS_TYPE : undefined,
          )
          if ("text" in result) text = result.text
          return result
        })
        if (error) return patch({ error })
        setOpened(null)
        setAdded({
          note: `Added ${keys.map(({ key }) => key).join(", ")} to the text. Nothing is saved yet.`,
          text,
        })
      },
      onClose: () => setOpened(null),
    }
  return {
    // The entry in the editor's ⋯. Absent for kinds without values.
    menu: kind
      ? [
          {
            id: "add-from-file",
            label: "Add from file…",
            disabled,
            select: () => void choose(),
          },
        ]
      : [],
    view,
    notice: added !== null && added.text === editor.text ? added.note : "",
  }
}

// Only headers are searched for, so read it even with non-UTF-8 or control characters mixed in
const pemText = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes)
const hasCertificate = (pem: string) => /-----BEGIN CERTIFICATE-----/.test(pem)
const hasPrivateKey = (pem: string) =>
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(pem)
