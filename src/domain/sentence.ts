// Makes a lower-case sentence fragment used mid-sentence into the form shown on its own line.
export const sentence = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1)
