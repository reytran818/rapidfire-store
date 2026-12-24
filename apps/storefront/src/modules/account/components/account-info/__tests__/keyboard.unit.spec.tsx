/** @jest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import AccountInfo from "../index"

it.each(["Email", "Name"])("starts the %s editor's tab sequence at its first editable field", (label) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  jest.useFakeTimers()
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)

  try {
    act(() => root.render(
      <form>
        <AccountInfo label={label} currentInfo="" clearState={jest.fn()}>
          <input type="hidden" name="id" />
          <input aria-label="Disabled field" disabled />
          <input aria-label="Read-only field" readOnly />
          <input aria-label={label === "Name" ? "First name" : "Email"} data-testid="first-field" />
          {label === "Name" && <input aria-label="Last name" data-testid="last-field" />}
        </AccountInfo>
        <button type="button" data-testid="next-editor">Edit next group</button>
      </form>
    ))

    const edit = host.querySelector<HTMLButtonElement>('[data-testid="edit-button"]')!
    expect(document.activeElement).toBe(document.body)
    edit.focus()
    // JSDOM does not implement the click a focused button generates on Enter.
    act(() => edit.click())

    const firstField = host.querySelector('[data-testid="first-field"]')!
    expect(edit.getAttribute("aria-label")).toBe(`Cancel editing ${label}`)
    expect(document.activeElement).toBe(firstField)

    // With native tab indices, controls after the focused field follow DOM order.
    const controls = Array.from(host.querySelectorAll("input:not([type=hidden]):not(:disabled), button:not(:disabled)"))
    expect(controls.slice(controls.indexOf(firstField)).map((control) => control.getAttribute("data-testid"))).toEqual([
      "first-field",
      ...(label === "Name" ? ["last-field"] : []),
      "edit-button",
      "save-button",
      "next-editor",
    ])

    edit.focus()
    act(() => edit.click())
    act(() => jest.runOnlyPendingTimers())
    expect(document.activeElement).toBe(edit)
    expect(edit.getAttribute("aria-label")).toBe(`Edit ${label}`)
  } finally {
    act(() => root.unmount())
    host.remove()
    jest.useRealTimers()
  }
})
