function createdIds(baseline, current) {
  if (![baseline, current].every((ids) => Array.isArray(ids) && ids.every((id) => typeof id === "string" && id.length > 0))) {
    throw new Error("E2E refuses cleanup without a complete ID baseline")
  }
  const original = new Set(baseline)
  return current.filter((id) => !original.has(id))
}

async function restoreAll(restorations, cleanup) {
  let failed = false
  for (const restore of [...restorations].reverse()) {
    try { await restore() } catch { failed = true }
  }
  await cleanup()
  if (failed) throw new Error("E2E admin settings restoration failed; module cleanup still ran")
}

async function closeAndCleanup(close, cleanup) {
  try { await close() } finally { await cleanup() }
}

module.exports = { createdIds, restoreAll, closeAndCleanup }
