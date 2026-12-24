type ImportRecord = {
  id: string
  file_name: string
  file_type: string
  status: string
  created_by?: string | null
  applied_by?: string | null
  applied_at?: Date | string | null
  rolled_back_by?: string | null
  rolled_back_at?: Date | string | null
  counts?: unknown
  created_at?: Date | string
}

export function serializeImport(record: ImportRecord, emails: Map<string, string>) {
  const name = (id?: string | null) => (id ? (emails.get(id) ?? id) : null)
  return {
    id: record.id,
    file_name: record.file_name,
    file_type: record.file_type,
    status: record.status,
    counts: record.counts ?? {},
    created_at: record.created_at ?? null,
    applied_at: record.applied_at ?? null,
    applied_by: record.applied_by ?? null,
    applied_by_email: name(record.applied_by ?? record.created_by),
    rolled_back_at: record.rolled_back_at ?? null,
    rolled_back_by: record.rolled_back_by ?? null,
    rolled_back_by_email: name(record.rolled_back_by),
  }
}
