import { MagnifyingGlass } from "@medusajs/icons"
import { Text } from "@medusajs/ui"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { findEntries, type Permissions } from "../../lib/nav-model"

/**
 * Finds any page or common action the person may use. Type, arrow keys, Enter. On this page Cmd/Ctrl+K focuses it
 * (capture phase, so the admin's own palette does not open on top); "/" does too when no field has focus.
 */
export const PageFinder = ({ permissions }: { permissions: Permissions }) => {
  const [query, setQuery] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const listId = useId()
  const results = useMemo(() => findEntries(query, permissions, 8), [query, permissions])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName))
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        e.stopPropagation()
        input.current?.focus()
        input.current?.select()
        setOpen(true)
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        input.current?.focus()
        setOpen(true)
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [])

  const go = (path: string) => {
    setOpen(false)
    setQuery("")
    navigate(path)
  }

  const onInputKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setOpen(true)
      setActive((a) => (results.length ? (a + 1) % results.length : 0))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActive((a) => (results.length ? (a - 1 + results.length) % results.length : 0))
    } else if (e.key === "Enter" && open && results[active]) {
      e.preventDefault()
      go(results[active].path)
    } else if (e.key === "Escape") {
      setOpen(false)
      setQuery("")
    }
  }

  const showList = open && query.trim().length > 0

  return (
    <div className="relative w-full max-w-md">
      <div className="bg-ui-bg-field shadow-borders-base focus-within:shadow-borders-interactive-with-active flex items-center gap-x-2 rounded-md px-3">
        <MagnifyingGlass className="text-ui-fg-muted shrink-0" />
        <input
          ref={input}
          role="combobox"
          aria-label="Find a page or action"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && results[active] ? `${listId}-${active}` : undefined}
          value={query}
          placeholder="Find a page or action"
          autoComplete="off"
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={onInputKey}
          className="txt-compact-small text-ui-fg-base placeholder:text-ui-fg-muted min-h-9 w-full bg-transparent outline-none"
        />
        <kbd className="bg-ui-bg-subtle text-ui-fg-subtle txt-compact-xsmall shrink-0 rounded px-1.5 py-0.5">⌘K</kbd>
      </div>
      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Matching pages and actions"
          className="bg-ui-bg-base shadow-elevation-flyout absolute left-0 right-0 z-10 mt-1 list-none overflow-hidden rounded-lg p-1"
        >
          {results.length === 0 && (
            <li role="presentation" className="px-3 py-2">
              <Text size="small" className="text-ui-fg-subtle">Nothing matches "{query.trim()}". Try a shorter word.</Text>
            </li>
          )}
          {results.map((r, i) => (
            <li
              key={r.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault()
                go(r.path)
              }}
              onMouseEnter={() => setActive(i)}
              className={`flex cursor-pointer items-center justify-between gap-x-3 rounded-md px-3 py-2 ${i === active ? "bg-ui-bg-base-hover" : ""}`}
            >
              <span className="txt-compact-small text-ui-fg-base">{r.label}</span>
              <span className="txt-compact-xsmall text-ui-fg-subtle shrink-0">{r.kind === "action" ? `Opens ${r.hint}` : r.hint}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
