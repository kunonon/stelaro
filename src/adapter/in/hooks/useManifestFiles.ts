import { useState } from "react"
import { decodeBase64, readText } from "@/domain/base64"
import { errorText } from "@/domain/error-text"
import type { DesktopApi } from "@/port/desktop-api"

// Adds the contents of the chosen files to the paste field. Used by bulk creation and comparison
// with the cluster. If the field already has text, appends after it, separated by `---`.
export function useManifestFiles(
  desktop: Pick<DesktopApi, "pickUploadFiles" | "readDataFiles">,
  onAdd: (add: (text: string) => string) => void,
) {
  const [reading, setReading] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])
  const choose = async () => {
    if (reading) return
    setReading(true)
    try {
      const paths = await desktop.pickUploadFiles()
      if (!paths || paths.length === 0) return
      const files = (await desktop.readDataFiles(paths)).map(
        ({ name, content, error }) => {
          const bytes = content === null ? null : decodeBase64(content)
          const text = bytes && readText(bytes)
          return {
            text,
            error: error ?? (text === null ? "This is not a text file" : ""),
            name,
          }
        },
      )
      // In YAML, the line ending style does not affect values. A leading BOM is not part of YAML.
      const texts = files.flatMap(({ text }) =>
        text === null
          ? []
          : [text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n")],
      )
      setErrors(
        files.flatMap(({ name, error }) =>
          error ? [`${name}: ${error}`] : [],
        ),
      )
      if (texts.length > 0)
        onAdd((text) =>
          [...(text.trim() === "" ? [] : [text]), ...texts]
            .map((part) => (part.endsWith("\n") ? part : `${part}\n`))
            .join("---\n"),
        )
    } catch (cause) {
      setErrors([`Could not read the files: ${errorText(cause)}`])
    } finally {
      setReading(false)
    }
  }
  return { reading, errors, choose: () => void choose() }
}

export type ManifestFiles = ReturnType<typeof useManifestFiles>
