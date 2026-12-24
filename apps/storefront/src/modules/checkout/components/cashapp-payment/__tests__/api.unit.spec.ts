/** @jest-environment jsdom */
import { getCashAppOrder, reportCashAppPaid } from "../api"

// Review qa10-fixes-fix2 finding 1: the order read takes an abort signal so its deadline also stops the request;
// the "I've paid" report is a POST and gets no deadline (a timed-out report could have reached the server).
const fetchMock = jest.fn()
beforeEach(() => {
  fetchMock.mockReset()
  Object.assign(globalThis, { fetch: fetchMock })
})

it("passes the signal to the order read's fetch and maps an abort to a failed read (status 0)", async () => {
  const controller = new AbortController()
  fetchMock.mockImplementation((_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
    })
  )
  const pending = getCashAppOrder("order_1", controller.signal)
  expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal)
  controller.abort()
  await expect(pending).resolves.toMatchObject({ ok: false, status: 0, body: null })
})

it("reads without a signal when none is given", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ cashapp: null }) })
  await getCashAppOrder("order_1")
  expect(fetchMock.mock.calls[0][1].signal).toBeUndefined()
})

it("never puts a signal on the payment report", async () => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ reported: true, cashapp: null }) })
  await reportCashAppPaid("order_1", "$example")
  expect(fetchMock.mock.calls[0][1].method).toBe("POST")
  expect(fetchMock.mock.calls[0][1].signal).toBeUndefined()
})
