import { expect, it } from "vitest"
import { markdownText, tsvText } from "@/domain/table-text"

const table = {
  columns: ["Name", "Message"],
  rows: [["a|b\\", "<none>\nsecond\tline"]],
}

it("Markdown keeps separators, newlines and tags from breaking the form", () => {
  expect(markdownText(["Context: dev", "Search: <none>"], [table])).toBe(
    [
      "- Context: dev",
      "- Search: \\<none>",
      "",
      "| Name | Message |",
      "| --- | --- |",
      "| a\\|b\\\\ | \\<none><br>second line |",
    ].join("\n"),
  )
})

it("Markdown adds headings to per-kind tables", () => {
  const text = markdownText(
    ["2 matches"],
    [
      { title: "Pods", columns: ["Name"], rows: [["web-0"]] },
      { title: "Services", columns: ["Name"], rows: [["web"]] },
    ],
  )
  expect(text).toContain("### Pods\n\n| Name |")
  expect(text).toContain("### Services\n\n| Name |")
})

it("TSV keeps only header and value rows, turning separators into spaces and formulas into text", () => {
  expect(
    tsvText([
      {
        title: "Pods",
        columns: ["Name", "Value"],
        rows: [
          ["=1+1", "a\tb\nc"],
          ["-1", "-x"],
          ["+cmd", "@x"],
        ],
      },
      { columns: ["Name"], rows: [["web"]] },
    ]),
  ).toBe("Name\tValue\n'=1+1\ta b c\n-1\t'-x\n'+cmd\t'@x\n\nName\nweb")
})
