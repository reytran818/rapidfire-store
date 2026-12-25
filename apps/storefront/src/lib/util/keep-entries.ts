/**
 * `<form action={...} ref={keepEntries}>`: what the shopper typed, picked and ticked stays when a save is refused or lost.
 * React resets such a form whenever its action ends, an error answer included: text fields go back to what they opened
 * with, a list to its first option and a tick box to its first state, so a second tap would send something nobody chose.
 * React's own `onReset` does not fire for that reset, so the listener sits on the element. A Cancel button
 * (`type="reset"`) still clears the form.
 */
export const keepEntries = (form: HTMLFormElement | null) => {
  let canceled = false
  form?.addEventListener("click", (event) => {
    canceled = !!(event.target as Element).closest("[type=reset]")
  })
  form?.addEventListener("reset", (event) => {
    if (!canceled) event.preventDefault()
    canceled = false
  })
}
