"use client"

import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore } from "react"

const createLive = <T,>(first: T) => {
  let value = first
  const listeners = new Set<() => void>()
  return {
    set: (next: T) => {
      value = next
      listeners.forEach((listener) => listener())
    },
    /** What useSyncExternalStore asks for: a way to hear of changes, the value now, the value the server drew the page with. */
    read: [
      (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      () => value,
      () => first,
    ] as const,
  }
}

/**
 * A context for what stands above the pages and changes while a page is still waking up: the cart, sign-in, the messages.
 *
 * The server sends every page complete, and React wakes it part by part as the scripts arrive. When an ordinary context changes
 * above a part that is still asleep, React cannot know whether that part reads it, throws the part away and shows its placeholder
 * until the script is there: on a slow phone the product list vanished for seconds. Here the context itself never changes. It holds
 * one store, and a change goes straight to the components that read it, all of them awake. A part that wakes up later first takes
 * the value the server drew it with, so its HTML fits, and right after that the current one.
 *
 * `outside` is what a component reads that has no provider above it.
 */
export function createLiveContext<T>(outside: T) {
  const Context = createContext(createLive(outside))
  function Provider({ value, children }: { value: T; children: React.ReactNode }) {
    const [live] = useState(() => createLive(value))
    useLayoutEffect(() => live.set(value), [live, value])
    return <Context value={live}>{children}</Context>
  }
  const useValue = () => useSyncExternalStore(...useContext(Context).read)
  return [Provider, useValue] as const
}
