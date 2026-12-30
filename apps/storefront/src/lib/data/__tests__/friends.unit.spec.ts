import { acceptsInvites, bindFriend, retrieveFriends, visitFriend } from "../friends"

const request = jest.fn()
const jar = { get: jest.fn(), set: jest.fn(), delete: jest.fn() }
const auth = jest.fn()
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: (...args: unknown[]) => request(...args) } } }))
jest.mock("@lib/util/shopper-ip", () => ({ withShopperIp: (work: () => unknown) => work() }))
jest.mock("next/headers", () => ({ cookies: () => jar }))
jest.mock("../cookies", () => ({ getAuthHeaders: () => auth() }))

beforeEach(() => {
  jest.resetAllMocks()
  auth.mockReturnValue({})
})

it("never captures an ordinary visit and hides invitations on failure or when disabled", async () => {
  expect(await visitFriend()).toBeNull()
  expect(await retrieveFriends()).toBeNull()
  expect(request).not.toHaveBeenCalled()
  request.mockResolvedValueOnce({ offer: null }).mockRejectedValueOnce(new Error())
  expect(await visitFriend("unknown")).toBeNull()
  expect(await acceptsInvites()).toBe(false)
  expect(jar.set).not.toHaveBeenCalled()
})

it("persists only an opaque receipt in an HTTP-only cookie and binds with the account token", async () => {
  const ticket = "a".repeat(64)
  const offer = { window: 7 }
  request.mockResolvedValue({ ticket, offer })
  expect(await visitFriend("ABC")).toEqual(offer)
  expect(jar.set).toHaveBeenCalledWith("_rf_friend", ticket, expect.objectContaining({
    httpOnly: true, maxAge: 7 * 86400, path: "/", sameSite: "lax",
  }))
  jar.get.mockReturnValue({ value: ticket })
  await visitFriend("XYZ")
  expect(request).toHaveBeenLastCalledWith("/store/friend-visit", {
    body: { ticket, code: "XYZ" }, cache: "no-store", method: "POST",
  })
  await bindFriend()
  expect(jar.delete).not.toHaveBeenCalled()
  auth.mockReturnValue({ authorization: "Bearer example" })
  await bindFriend()
  expect(request).toHaveBeenLastCalledWith("/store/customers/me/friends", {
    body: { ticket }, cache: "no-store", method: "POST", headers: auth(), signal: expect.any(AbortSignal),
  })
  expect(jar.delete).toHaveBeenCalledWith("_rf_friend")
})

it("retries a transient binding failure with the same receipt and deletes only on success", async () => {
  const ticket = "a".repeat(64)
  jar.get.mockReturnValue({ value: ticket })
  auth.mockReturnValue({ authorization: "Bearer example" })
  request.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce({ ok: true })
  await bindFriend()
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1]).toEqual(request.mock.calls[0])
  expect(jar.delete).toHaveBeenCalledTimes(1)
})

it("keeps a rate-limited receipt until a later attempt succeeds", async () => {
  jar.get.mockReturnValue({ value: "a".repeat(64) })
  auth.mockReturnValue({ authorization: "Bearer example" })
  request.mockRejectedValueOnce({ status: 429 }).mockResolvedValueOnce({ ok: true })
  expect(await bindFriend()).toBe(false)
  expect(jar.delete).not.toHaveBeenCalled()
  expect(await bindFriend()).toBe(true)
  expect(jar.delete).toHaveBeenCalledTimes(1)
})

it("tries once with a short limit at checkout and keeps the receipt for the shell", async () => {
  jar.get.mockReturnValue({ value: "a".repeat(64) })
  auth.mockReturnValue({ authorization: "Bearer example" })
  request.mockRejectedValue(new Error("unavailable"))
  expect(await bindFriend({ quick: true })).toBe(false)
  expect(request).toHaveBeenCalledTimes(1)
  expect(jar.delete).not.toHaveBeenCalled()
  const signal = request.mock.calls[0][1].signal as AbortSignal
  expect(signal).toBeInstanceOf(AbortSignal)
})

describe("acceptsInvites keeps the last good answer for a short time", () => {
  // Module state is per process and the same for every shopper, so each case starts a fresh module.
  let accepts: typeof acceptsInvites
  let now = 1_000_000
  beforeEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    jest.isolateModules(() => { accepts = require("../friends").acceptsInvites })
    jest.spyOn(Date, "now").mockImplementation(() => now)
    now = 1_000_000
  })
  afterEach(() => jest.restoreAllMocks())

  it("shows the link on a rate limit or an outage right after an 'on' answer", async () => {
    request.mockResolvedValueOnce({ enabled: true })
    expect(await accepts()).toBe(true)
    now += 20_000
    request.mockRejectedValueOnce(Object.assign(new Error("Too many"), { status: 429 }))
    expect(await accepts()).toBe(true)
    now += 20_000
    request.mockRejectedValueOnce(new Error("down"))
    expect(await accepts()).toBe(true)
  })

  it("hides the link as soon as the store answers 'off', and a failure afterwards does not bring it back", async () => {
    request.mockResolvedValueOnce({ enabled: true })
    expect(await accepts()).toBe(true)
    request.mockResolvedValueOnce({ enabled: false })
    expect(await accepts()).toBe(false)
    request.mockRejectedValueOnce(new Error("down"))
    expect(await accepts()).toBe(false)
  })

  it("forgets the answer after a minute, so 'off' cannot stay hidden behind a long outage", async () => {
    request.mockResolvedValueOnce({ enabled: true })
    expect(await accepts()).toBe(true)
    now += 61_000
    request.mockRejectedValueOnce(new Error("down"))
    expect(await accepts()).toBe(false)
  })

  it("has no answer to keep before the first good read", async () => {
    request.mockRejectedValueOnce(new Error("down"))
    expect(await accepts()).toBe(false)
  })

  it("gives up on a read that never answers after 3 seconds and uses the kept answer", async () => {
    request.mockResolvedValueOnce({ enabled: true })
    expect(await accepts()).toBe(true)
    request.mockImplementationOnce((_path: string, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason))
    }))
    const started = performance.now()
    expect(await accepts()).toBe(true)
    const waited = performance.now() - started
    expect(waited).toBeGreaterThanOrEqual(2900)
    expect(waited).toBeLessThan(4500)
  }, 10_000)
})
