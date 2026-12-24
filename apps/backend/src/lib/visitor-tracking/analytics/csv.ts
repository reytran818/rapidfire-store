export function csvCell(value: unknown): string {
  let text = String(value ?? "").replace(/[\r\n\t\u0000-\u001f]/g, " ")
  if (/^\s*[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

/** Flatten aggregate responses only; the read service never returns raw subjects, addresses or coordinates. */
export function analyticsCsv(value: unknown): string {
  const rows: unknown[][] = [["section", "metric", "value"]]
  function walk(input: unknown, path: string) {
    if (input && typeof input === "object") {
      for (const [key, child] of Object.entries(input)) walk(child, path ? `${path}.${key}` : key)
    } else rows.push([path.split(".")[0], path, input])
  }
  walk(value, "")
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n"
}
