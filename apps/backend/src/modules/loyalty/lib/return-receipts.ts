/** One time something was received on a return: a confirmed change of the order, of the type RETURN_RECEIVE. */
export type ReceiptRound = {
  return_id?: string | null
  actions?: Array<{ action: string; details?: { reference_id?: string; quantity?: unknown } | null }> | null
}

/** ChangeActionType of the order module, as text: the staff pages use this file too and cannot load server code. */
export const RECEIPT_ACTIONS = ["RECEIVE_RETURN_ITEM", "RECEIVE_DAMAGED_RETURN_ITEM"]

/**
 * Everything received on a return line. A return received in several rounds keeps only the last round on its own line, so
 * the rounds are added up, damaged units included. The return is named on the change: Medusa empties that field on the
 * single actions. A line without a readable number stays as it is.
 */
export function receivedUnits(line: { return_id: string; item_id: string; received_quantity: unknown }, rounds: ReceiptRound[]): unknown {
  const last = Number(line.received_quantity)
  if (!(last > 0)) return line.received_quantity
  const all = rounds.filter((round) => round.return_id === line.return_id).flatMap((round) => round.actions ?? [])
    .filter((row) => RECEIPT_ACTIONS.includes(row.action) && row.details?.reference_id === line.item_id)
    .reduce((sum, row) => sum + (Number(row.details?.quantity) || 0), 0)
  return Math.max(last, all)
}
