// A 403 is the server saying "your role may not do this". Asking again cannot change that, so the shared error boxes
// leave out their "Try again" / "Retry" action for it and say so in the server's own plain sentence.
export const isRefusal = (error: unknown): boolean => (error as { status?: unknown } | null | undefined)?.status === 403
