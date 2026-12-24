import type { ILockingModule } from "@medusajs/framework/types"
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { Modules } from "@medusajs/framework/utils"
import { POST } from "../cart/route"
import { FakeAffiliateService, fakeScope } from "../../../../modules/affiliate/__tests__/fakes"

const NOW = new Date("2026-11-17T12:00:00Z")
const click = (days: number) => new Date(NOW.getTime() - days * 86_400_000)
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function setup() {
  const service = new FakeAffiliateService()
  const first = service.seedAffiliate({ email: "first@example.com" }, { promotion_code: "SPRING10" })
  const second = service.seedAffiliate({ email: "second@example.com" }, { code: "Winter", code_key: "winter", promotion_code: "WINTER10" })
  const cart = { id: "cart_concurrent", completed_at: null as Date | null }
  const scope = fakeScope(service, {}, { [cart.id]: cart }, {}, { locking: true })
  const locking = scope.resolve(Modules.LOCKING) as ILockingModule
  const post = async (code: string, days: number) => {
    let response: unknown
    await POST({ scope, body: { cart_id: cart.id, code, clicked_at: click(days).toISOString(), source: "link" } } as unknown as MedusaRequest, {
      setHeader() {}, json(body: unknown) { response = body },
    } as unknown as MedusaResponse)
    return response
  }
  return { service, first, second, cart, locking, post }
}

beforeEach(() => { jest.useFakeTimers({ now: NOW }) })
afterEach(() => { jest.useRealTimers() })

it("keeps the newer code and promotion when two guest requests compete on one cart", async () => {
  const { service, first, cart, locking, post } = setup()
  await service.createAffiliateCartAttributions({ cart_id: cart.id, code_id: first.code.id, code_key: "spring", source: "link", first_seen_at: click(5), last_seen_at: click(5) })
  const newerRead = deferred()
  const releaseNewer = deferred()
  const olderStarted = deferred()
  const newerCommitted = deferred()
  const list = service.listAffiliateCartAttributions
  let reads = 0
  jest.spyOn(service, "listAffiliateCartAttributions").mockImplementation(async (filters, config) => {
    const rows = (await list(filters, config)).map((row) => ({ ...row }))
    if (++reads === 1) {
      newerRead.resolve()
      await releaseNewer.promise
    } else if (reads === 2) {
      olderStarted.resolve()
      await newerCommitted.promise
    }
    return rows
  })
  const execute = locking.execute.bind(locking)
  let attempts = 0
  jest.spyOn(locking, "execute").mockImplementation((keys, job, options) => {
    if (keys === cart.id && ++attempts === 2) olderStarted.resolve()
    return execute(keys, job, options)
  })

  const newer = post("Winter", 1).finally(newerCommitted.resolve)
  await newerRead.promise
  const older = post("Spring", 3)
  await olderStarted.promise
  releaseNewer.resolve()
  const responses = await Promise.all([newer, older])

  expect(service.attributions.rows).toHaveLength(1)
  expect(service.attributions.rows[0]).toMatchObject({ code_key: "winter", first_seen_at: click(1), last_seen_at: click(1) })
  expect(responses).toEqual([
    { recorded: true, code: "Winter", promotion_code: "WINTER10" },
    { recorded: true, code: "Winter", promotion_code: "WINTER10" },
  ])
})

it("rechecks completion after waiting for the native cart lock", async () => {
  const { service, cart, locking, post } = setup()
  const completing = deferred()
  const release = deferred()
  const attempted = deferred()
  const completion = locking.execute(cart.id, async () => {
    completing.resolve()
    await release.promise
    cart.completed_at = NOW
  })
  await completing.promise
  const execute = locking.execute.bind(locking)
  jest.spyOn(locking, "execute").mockImplementation((keys, job, options) => {
    if (keys === cart.id) attempted.resolve()
    return execute(keys, job, options)
  })
  const response = post("Spring", 1)
  await Promise.race([attempted.promise, response])
  release.resolve()
  await completion

  expect(await response).toEqual({ recorded: false })
  expect(service.attributions.rows).toHaveLength(0)
})
