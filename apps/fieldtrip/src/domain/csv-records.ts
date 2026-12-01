export type CsvRecord = Record<string, string>

const MAX_CSV_CHARACTERS = 5_000_000
const MAX_CSV_ROWS = 2_000
const MAX_CSV_COLUMNS = 100

export function parseCsvRecords(source: string): CsvRecord[] {
  if (source.length > MAX_CSV_CHARACTERS) throw new Error("CSV source exceeds the preview limit.")

  const matrix: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  let afterQuotedField = false

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          cell += '"'
          index += 1
        } else { quoted = false; afterQuotedField = true }
      } else cell += character
      continue
    }

    if (character === '"') {
      if (cell.length) throw new Error("CSV source has an unexpected quote.")
      quoted = true
    } else if (character === ",") {
      row.push(cell)
      cell = ""
      afterQuotedField = false
    } else if (character === "\n" || character === "\r") {
      row.push(cell)
      if (row.some((value) => value.length)) matrix.push(row)
      row = []
      cell = ""
      afterQuotedField = false
      if (character === "\r" && source[index + 1] === "\n") index += 1
      if (matrix.length > MAX_CSV_ROWS + 1) throw new Error("CSV source has too many rows to preview.")
    } else {
      if (afterQuotedField) throw new Error("CSV source has text after a closed quoted field.")
      cell += character
    }
  }

  if (quoted) throw new Error("CSV source has an unterminated quoted field.")
  row.push(cell)
  if (row.some((value) => value.length)) matrix.push(row)
  if (!matrix.length) return []

  const headers = matrix[0].map((header, index) => (index === 0 ? header.replace(/^\uFEFF/, "") : header).trim())
  if (headers.length > MAX_CSV_COLUMNS || headers.some((header) => !header) || new Set(headers).size !== headers.length) {
    throw new Error("CSV source needs unique, named columns to preview.")
  }

  return matrix.slice(1).map((values) => {
    if (values.length > headers.length) throw new Error("CSV source rows do not match the header columns.")
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]))
  })
}
