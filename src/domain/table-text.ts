// Markdown and TSV text for copying a list.

export interface TextTable {
  // Heading written before a table (kind name in all-kinds search). Shown only in Markdown.
  title?: string
  columns: string[]
  rows: string[][]
}

// < keeps <none> from vanishing as an HTML tag. \ keeps the following | separator from being
// canceled.
const markdownCell = (value: string) =>
  value
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/</g, "\\<")
    .replace(/\r\n|\r|\n/g, "<br>")
    .replace(/\t/g, " ")

const markdownRow = (cells: string[]) =>
  `| ${cells.map(markdownCell).join(" | ")} |`

// lines are sentences before the table (provenance). Bulleted so rendering does not join them into
// one line.
export function markdownText(lines: string[], tables: TextTable[]): string {
  return [
    lines.map((line) => `- ${markdownCell(line)}`).join("\n"),
    ...tables.map(({ title, columns, rows }) =>
      [
        ...(title ? [`### ${title}`, ""] : []),
        markdownRow(columns),
        `|${columns.map(() => " --- |").join("")}`,
        ...rows.map(markdownRow),
      ].join("\n"),
    ),
  ].join("\n\n")
}

// Pasted into spreadsheets, so separators become spaces. Values read as formulas (annotations and
// event text can be written by others) get ' in front to make them text. The number -1 stays as is.
const tsvCell = (value: string) => {
  const flat = value.replace(/\r\n|\r|\n|\t/g, " ")
  return /^[=+@]/.test(flat) || (/^-./.test(flat) && Number.isNaN(Number(flat)))
    ? `'${flat}`
    : flat
}

// Header and value rows only. Multiple tables are separated by empty lines.
export function tsvText(tables: TextTable[]): string {
  return tables
    .map(({ columns, rows }) =>
      [columns, ...rows]
        .map((cells) => cells.map(tsvCell).join("\t"))
        .join("\n"),
    )
    .join("\n\n")
}
