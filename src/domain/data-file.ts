// A file on this computer read to add to a ConfigMap or Secret.
export interface DataFile {
  path: string
  // The last part of the path. A candidate for the key.
  name: string
  // The content (base64). null if it cannot be read, with the reason in error.
  content: string | null
  error: string | null
}
