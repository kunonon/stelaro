// Makes a byte array into base64.
export function encodeBase64(bytes: Uint8Array): string {
  let characters = ""
  for (const byte of bytes) characters += String.fromCharCode(byte)
  return btoa(characters)
}

export const encodeText = (text: string): string =>
  encodeBase64(new TextEncoder().encode(text))

// null if not valid base64.
export function decodeBase64(value: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
  } catch {
    return null
  }
}

// Keeps a leading BOM (so it is not lost when written back). null if not UTF-8.
export function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    )
  } catch {
    return null
  }
}

// Returns only values that can be shown as text on screen. Values containing control characters
// other than tab and newline are not regarded as text even if UTF-8, and are null.
export function readText(bytes: Uint8Array): string | null {
  const text = decodeUtf8(bytes)
  return text !== null && hasControlCharacter(text) ? null : text
}

// Whether it contains control characters other than tab and newline.
export const hasControlCharacter = (text: string): boolean =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: looks for control characters
  /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)
