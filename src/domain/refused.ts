// Why something could not be read from the cluster. code is the HTTP code the API server returned,
// or null when there was no response. Stringifying gives just the reason text, so it can be passed
// directly to errorMessage and errorText.
export class RefusedError {
  constructor(
    readonly code: number | null,
    readonly reason: string,
  ) {}

  toString() {
    return this.reason
  }
}

const codeOf = (cause: unknown) =>
  cause instanceof RefusedError ? cause.code : null

// Rejected for lack of permission. Background refreshes do not request it again until asked.
export const isForbidden = (cause: unknown) => codeOf(cause) === 403

// The continue token has expired. Reading cannot resume from where it left off.
export const isExpired = (cause: unknown) => codeOf(cause) === 410

// There is no object with that name.
export const isMissing = (cause: unknown) => codeOf(cause) === 404
