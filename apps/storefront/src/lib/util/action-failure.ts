// A server action that cannot throw its message (Next redacts it in production) returns this shape instead.
export type ActionFailure = { ok: false; message: string }

export function isActionFailure(result: unknown): result is ActionFailure {
  return typeof result === "object" && result !== null && (result as { ok?: unknown }).ok === false && typeof (result as { message?: unknown }).message === "string"
}
