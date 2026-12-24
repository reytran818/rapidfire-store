// Import rows for the admin: the history list leaves out the stored rows.
export function serializeImport(record: any, detail = false) {
  return {
    id: record.id as string,
    file_name: record.file_name as string,
    file_type: record.file_type as string,
    mode: record.mode as string,
    status: record.status as string,
    summary: record.summary,
    created_by: record.created_by ?? null,
    created_at: record.created_at,
    applied_by: record.applied_by ?? null,
    applied_at: record.applied_at ?? null,
    rolled_back_by: record.rolled_back_by ?? null,
    rolled_back_at: record.rolled_back_at ?? null,
    applied: record.applied ? { changes: record.applied.changes?.length ?? 0, ...(detail ? record.applied : {}) } : null,
    rollback: record.rollback ?? null,
    ...(detail ? { plan: record.preview?.plan ?? null } : {}),
  }
}
