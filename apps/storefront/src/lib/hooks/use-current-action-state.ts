"use client"

import { startTransition, useActionState, useRef } from "react"
import { useRequestGeneration } from "./use-request-generation"

/** React queues form actions. Capture freshness at dispatch, before that queue,
 * so an old form reply cannot become current when its target has changed.
 */
export function useCurrentActionState<State, Payload>(
  action: (state: State, payload: Payload) => State | Promise<State>,
  initialState: State,
  dependencies: readonly unknown[] = [],
): [State, (payload: Payload) => void, boolean] {
  const requests = useRequestGeneration(dependencies)
  const published = useRef<Awaited<State>>(initialState as Awaited<State>)
  const [state, dispatch, pending] = useActionState<
    State,
    { payload: Payload; current: () => boolean }
  >(async (previous, request) => {
    const next = await action(previous, request.payload)
    if (!request.current()) return published.current
    published.current = next
    return next
  }, initialState as Awaited<State>)
  return [
    state,
    (payload: Payload) => {
      const current = requests.begin()
      startTransition(() => dispatch({ payload, current }))
    },
    pending,
  ]
}
