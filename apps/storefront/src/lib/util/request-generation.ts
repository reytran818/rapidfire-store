/** One freshness rule for asynchronous state owners, including external stores. */
export function createRequestGeneration(active = true) {
  const channels = new Map<unknown, object>()
  return {
    invalidate: () => channels.clear(),
    activate: () => {
      channels.clear()
      active = true
      return () => {
        active = false
        channels.clear()
      }
    },
    begin: (channel?: unknown) => {
      const current: () => boolean = () => active && channels.get(channel) === current
      channels.set(channel, current)
      return current
    },
  }
}
