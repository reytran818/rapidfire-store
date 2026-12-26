import { useSyncExternalStore } from "react"

/**
 * Where the messages are: on the page, or inside the dialog that is open. The dialog library takes the page behind a dialog out
 * of use and closes the dialog on a tap outside it. A message left on the page could be read there, but a tap on its "Undo" went
 * to the button below it or closed the cart. The dialog opened last counts: one can still be closing while the next one opens.
 * A message that changes its place is drawn anew: it comes in again and stays its full time.
 */
const hosts: HTMLElement[] = []
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The ref of the element that holds the messages in an open dialog. */
export function toastHost(node: HTMLElement | null) {
  if (!node) return
  hosts.push(node)
  changed()
  return () => {
    hosts.splice(hosts.indexOf(node), 1)
    changed()
  }
}

/** That element, or null while the messages are on the page. */
export const useToastHost = () =>
  useSyncExternalStore(subscribe, () => hosts[hosts.length - 1] ?? null, () => null)
