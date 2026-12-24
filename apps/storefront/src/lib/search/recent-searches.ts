/**
 * Recent searches for the Search sheet (owner question 59, decided A on 2026-12-03): at most five searches, held in
 * this tab's memory only. Nothing is written to localStorage, cookies or the server and nothing is tracked; a reload or
 * closing the tab forgets them, and "Clear recent searches" empties the list at once.
 */
export const MAX_RECENT_SEARCHES = 5
const MAX_LENGTH = 80

let recent: readonly string[] = []
const listeners = new Set<() => void>()

const notify = () => listeners.forEach((listener) => listener())
const fold = (term: string) => term.toLowerCase().replace(/\s+/g, " ")

export function rememberSearch(input: string) {
  const term = input.trim().replace(/\s+/g, " ").slice(0, MAX_LENGTH)
  if (term.length < 2) return
  recent = [term, ...recent.filter((t) => fold(t) !== fold(term))].slice(0, MAX_RECENT_SEARCHES)
  notify()
}

export function clearRecentSearches() {
  if (recent.length === 0) return
  recent = []
  notify()
}

export const getRecentSearches = () => recent
const EMPTY: readonly string[] = []
export const getServerRecentSearches = () => EMPTY

export function subscribeRecentSearches(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
