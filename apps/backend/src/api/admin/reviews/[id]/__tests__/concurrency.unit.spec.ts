import { POST } from "../route"
import { GET } from "../../../../store/reviews/route"
import { POST as report } from "../../../../store/reviews/[id]/report/route"
import { createMedusaContainer, MedusaError, Modules } from "@medusajs/framework/utils"
import { asValue } from "@medusajs/framework/awilix"
import type { ILockingProvider } from "@medusajs/framework/types"
import LockingModule from "@medusajs/locking"
import { EventEmitter } from "node:events"
import { serialiseCustomerRequest } from "../../../../../lib/data-requests/routes"
import { installErasureWriteGuards } from "../../../../../lib/data-requests/writer-guard"

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}
const response = () => {
  const res = Object.assign(new EventEmitter(), { status: jest.fn(), json: jest.fn(), setHeader: jest.fn() })
  res.status.mockReturnValue(res)
  res.json.mockImplementation(() => {
    res.emit("finish")
    return res
  })
  return res
}

async function fixture() {
  let row: any = {
    id: "rev_test", product_id: "prod_test", status: "pending", rating: 5, title: null,
    body: "The jar was sealed.", original_body: "The jar was sealed. contact@example.com.",
    original_title: null, staff_note: null, moderated_at: null, report_count: 0,
    display_name: "Verified customer", created_at: "2026-01-01T00:00:00Z",
  }
  let reports: any[] = []
  // Load the installed default provider through the public module, without opening a database.
  const providers = createMedusaContainer()
  providers.register({ logger: asValue({ info: jest.fn() }) })
  for (const loader of LockingModule.loaders ?? []) await loader({ container: providers, options: {} } as never)
  const locking = providers.resolve<ILockingProvider>("lp_in-memory")
  const service = {
    listReviews: jest.fn(async (filters: any) => filters.status && filters.status !== row.status ? [] : [{ ...row }]),
    updateReviews: jest.fn(async (patch: any) => {
      row = { ...row, ...patch }
      return { ...row }
    }),
    listReviewReports: jest.fn(async () => reports.map((r) => ({ ...r }))),
    deleteReviewReports: jest.fn(async (ids: string[]) => { reports = reports.filter((r) => !ids.includes(r.id)) }),
    createReviewReports: jest.fn(async (data) => { reports.push({ id: "report_new", ...data, created_at: new Date(Date.now() + 1000) }) }),
  }
  const services: Record<string, unknown> = {
    [Modules.LOCKING]: locking,
    review: service,
    emailLifecycle: { listEmailSuppressions: async () => [] },
  }
  const scope = { resolve: (key: string): any => {
    if (!(key in services)) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "Module unavailable")
    return services[key]
  } }
  const request = (body: any) => ({ scope, params: { id: "rev_test" }, body, auth_context: { actor_id: "user_test" } })
  return { service, scope, request, locking, row: () => row, reports: () => reports, seedReport: () => reports.push({ id: "report_old", reporter_key: "v:old", created_at: "2025-01-01" }) }
}

it("serializes approval against an edit restoring contact text through the admin route", async () => {
  const f = await fixture()
  const read = deferred()
  const resume = deferred()
  f.service.listReviews.mockImplementationOnce(async () => {
    const snapshot = { ...f.row() }
    read.resolve()
    await resume.promise
    return [snapshot]
  })
  const approval = POST(f.request({ action: "approve" }) as never, response() as never)
  await read.promise
  const editResponse = response()
  const edit = POST(f.request({ body: "The jar was sealed. contact@example.com." }) as never, editResponse as never)
  await tick()
  resume.resolve()
  await Promise.all([approval, edit])
  const publicResponse = response()
  await GET({ scope: f.scope, query: { product_id: "prod_test" } } as never, publicResponse as never)
  expect(JSON.stringify(publicResponse.json.mock.calls)).not.toContain("contact@example.com")
  expect(editResponse.status).toHaveBeenCalledWith(409)
  expect(f.row().screening.blocked).toBe(false)
})

it("reloads and refuses approval when the restoring edit commits first", async () => {
  const f = await fixture()
  await POST(f.request({ body: "The jar was sealed. contact@example.com." }) as never, response() as never)
  const res = response()
  await POST(f.request({ action: "approve" }) as never, res as never)
  expect(res.status).toHaveBeenCalledWith(409)
  expect(f.row().status).toBe("pending")
})

it("keeps a new report submitted during decision cleanup in the new decision period", async () => {
  const f = await fixture()
  f.seedReport()
  const cleaning = deferred()
  const resume = deferred()
  const deleteReports = f.service.deleteReviewReports.getMockImplementation()!
  f.service.deleteReviewReports.mockImplementationOnce(async (ids) => {
    cleaning.resolve()
    await resume.promise
    await deleteReports(ids)
  })
  const approval = POST(f.request({ action: "approve" }) as never, response() as never)
  await cleaning.promise
  const reporting = report({ scope: f.scope, params: { id: "rev_test" }, body: {}, headers: {}, socket: {} } as never, response() as never)
  await tick()
  resume.resolve()
  await Promise.all([approval, reporting])
  expect(f.row().report_count).toBe(1)
  expect(f.reports().map((r) => r.id)).toEqual(["report_new"])
})

it("completes guarded unpublish racing a report through the store serialization middleware", async () => {
  const f = await fixture()
  f.row().status = "approved"
  const read = deferred()
  const resume = deferred()
  const reportAttempted = deferred()
  let reporting = false
  const execute = f.locking.execute.bind(f.locking)
  jest.spyOn(f.locking, "execute").mockImplementation((keys, run, options) => {
    if (reporting && keys === "data-requests") reportAttempted.resolve()
    // Bound a regression's lock timeout without replacing the provider's keyed queue.
    return execute(keys, run, { ...options, timeout: 1 })
  })
  f.service.listReviews.mockImplementationOnce(async () => {
    const snapshot = { ...f.row() }
    read.resolve()
    await resume.promise
    return [snapshot]
  })
  installErasureWriteGuards(f.scope, ["review"])
  const adminResponse = response()
  const moderation = POST(f.request({ action: "unpublish" }) as never, adminResponse as never)
  await read.promise

  const reportResponse = response()
  const request = {
    scope: f.scope, params: { id: "rev_test" }, body: {}, method: "POST",
    originalUrl: "/store/reviews/rev_test/report", headers: {}, socket: {},
  }
  reporting = true
  const storeRequest = (async () => {
    let handler = Promise.resolve()
    await serialiseCustomerRequest(request as never, reportResponse as never, (error?: unknown) => {
      if (error) {
        handler = Promise.reject(error)
        reportResponse.emit("finish")
      } else {
        handler = report(request as never, reportResponse as never).catch((error) => {
          reportResponse.emit("finish")
          throw error
        })
      }
    })
    await handler
  })()
  const results = Promise.allSettled([moderation, storeRequest])
  await reportAttempted.promise
  resume.resolve()

  expect(await results).toEqual([{ status: "fulfilled", value: undefined }, { status: "fulfilled", value: undefined }])
  expect(adminResponse.json.mock.calls[0][0].review.status).toBe("pending")
  expect(reportResponse.json).toHaveBeenCalledWith({ ok: true })
  expect(f.row().status).toBe("pending")
  expect(f.reports()).toEqual([])
})
