/** @jest-environment jsdom */
import { act } from "react"
import { createRoot } from "react-dom/client"
import FriendWelcome from "../welcome"

const visit = jest.fn()
let receipt = false
jest.mock("@lib/data/friends", () => ({ visitFriend: (...args: unknown[]) => visit(...args) }))
jest.mock("@lib/context/shell-context", () => ({ useShell: () => ({ friendReceipt: receipt }) }))
jest.mock("@modules/common/components/localized-client-link", () => () => null)

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it.each([
  ["", false, 0], ["#other", false, 0], ["", true, 1], ["#invite=ABC", false, 1],
] as const)("only dispatches the server action with an invitation or private receipt (%s, %s)", async (hash, hasReceipt, calls) => {
  jest.useFakeTimers()
  receipt = hasReceipt
  visit.mockReset().mockResolvedValue(null)
  history.replaceState(null, "", "/" + hash)
  const root = createRoot(document.createElement("div"))
  try {
    document.documentElement.dataset.ageGate = "ok"
    await act(async () => root.render(<FriendWelcome />))
    await act(async () => { jest.runOnlyPendingTimers() })
    expect(visit).toHaveBeenCalledTimes(calls)
    if (calls) expect(visit).toHaveBeenCalledWith(hash ? "ABC" : undefined)
  } finally {
    await act(async () => root.unmount())
    jest.useRealTimers()
  }
})
jest.mock("../refer.css", () => ({}))
