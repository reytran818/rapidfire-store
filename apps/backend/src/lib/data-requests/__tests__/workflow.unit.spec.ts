jest.mock("../writer-guard", () => ({ ...jest.requireActual("../writer-guard"), installErasureWriteGuards: jest.fn() }))
jest.mock("@medusajs/framework/workflows-sdk", () => ({
  createStep: jest.fn(() => jest.fn()), createWorkflow: jest.fn(), StepResponse: jest.fn(), WorkflowResponse: jest.fn(),
}))
jest.mock("../engine", () => {
  const actual = jest.requireActual("../engine")
  return { ...actual, requestSettings: jest.fn(actual.requestSettings), loadSnapshot: jest.fn(), performDeletion: jest.fn() }
})
import { createStep } from "@medusajs/framework/workflows-sdk"
import { Modules } from "@medusajs/framework/utils"
import { installErasureWriteGuards, MAIL_KEYS, PAYMENT_KEYS } from "../writer-guard"
import { processDataRequest } from "../../../workflows/data-requests/process-data-request"
import { loadSnapshot, performDeletion, requestSettings } from "../engine"

describe("data request verification and audit ordering", () => {
  const inventory = { customer: [{ id: "cus_example", email: "requester@example.com" }], orders: [] }
  let audits: any[]
  const scope = { resolve: (key: string) => key === "staff" ? { createStaffAuditEntries: async (row: any) => { audits.push(row); return { id: "audit_example" } } } : { projectConfig: { http: { jwtSecret: "test-secret" } } } }
  const input = { actor_id: "usr_example", customer_id: "cus_example", action: "preview" as const }
  beforeEach(() => {
    jest.mocked(requestSettings).mockImplementation(jest.requireActual("../engine").requestSettings)
    audits = []
    jest.mocked(loadSnapshot).mockResolvedValue(inventory)
    jest.mocked(performDeletion).mockResolvedValue(undefined)
    delete process.env.DATA_REQUEST_EXPORT_ENABLED
    delete process.env.DATA_REQUEST_DELETE_ENABLED
  })
  afterEach(() => {
    delete process.env.DATA_REQUEST_EXPORT_ENABLED
    delete process.env.DATA_REQUEST_DELETE_ENABLED
  })

  it("F5: workflow discovery installs the writer boundary before requests and worker jobs run", () => {
    expect(installErasureWriteGuards).toHaveBeenCalledTimes(1)
  })

  it("takes the person's keys, every mail key, the shop's key and the address, in that order", async () => {
    const taken: unknown[] = []
    const lock = { execute: async (keys: unknown, job: () => Promise<unknown>, options: unknown) => { expect(options).toEqual({ timeout: 10, expire: 60 }); taken.push(keys); return job() } }
    const step = jest.mocked(createStep).mock.calls.find(([name]) => name === "process-data-request")![1] as unknown as (input: unknown, context: unknown) => Promise<unknown>
    await step(input, { container: { resolve: (key: string) => key === Modules.LOCKING ? lock : scope.resolve(key) } })
    expect(new Set([...MAIL_KEYS, ...PAYMENT_KEYS]).size).toBe(32)
    expect(taken).toEqual([["customer-data:cus_example"], [...MAIL_KEYS, ...PAYMENT_KEYS], "data-requests", expect.stringMatching(/^email-data:sha256:/)])
  })

  it("dry runs only inventory and audit, without writing customer records or logging email", async () => {
    const result = await processDataRequest(scope, input)
    expect(result.action).toBe("preview")
    expect(performDeletion).not.toHaveBeenCalled()
    expect(audits[0]).toMatchObject({ action: "data_request.preview", outcome: "ok" })
    expect(JSON.stringify(audits)).not.toContain("requester@example.com")
  })

  it.each([undefined, "false"])("erasure OFF (%s) leaves earned rewards untouched through preview, export and refused deletion", async (flag) => {
    if (flag !== undefined) process.env.DATA_REQUEST_DELETE_ENABLED = flag
    process.env.DATA_REQUEST_EXPORT_ENABLED = "true"
    const rewards = {
      loyalty_accounts: [{ id: "account_example", customer_id: "cus_example", store_credit_cents: 1000, clawback_cents: 0 }],
      loyalty_earnings: [{ id: "earning_example", account_id: "account_example", customer_id: "cus_example", earned_cents: 1000, applied_cents: 1000, target_cents: 1000, status: "available" }],
      loyalty_ledger: [{ id: "entry_example", account_id: "account_example", delta_credit_cents: 1000, reason: "earned" }],
    }
    const before = JSON.parse(JSON.stringify(rewards))
    jest.mocked(loadSnapshot).mockResolvedValue({ ...inventory, ...rewards })
    const loyaltyAccess = jest.fn(() => { throw new Error("Data requests must not write rewards while erasure is off") })
    const protectedScope = { resolve: (key: string) => key === "loyalty" ? loyaltyAccess() : scope.resolve(key) }
    const preview = await processDataRequest(protectedScope, input)
    expect(preview).toMatchObject({ action: "preview", settings: { deletion_enabled: false } })
    const verified = { ...input, verification_reference: "case_example", preview_token: "preview_token" in preview ? preview.preview_token : "" }
    expect(await processDataRequest(protectedScope, { ...verified, action: "export" })).toMatchObject({ action: "export" })
    await expect(processDataRequest(protectedScope, { ...verified, action: "delete" })).rejects.toThrow("Deletion is off")
    expect(performDeletion).not.toHaveBeenCalled()
    expect(loyaltyAccess).not.toHaveBeenCalled()
    expect(rewards).toEqual(before)
  })

  it("refuses exports without an approved verification case even when the action is enabled", async () => {
    process.env.DATA_REQUEST_EXPORT_ENABLED = "true"
    await expect(processDataRequest(scope, { ...input, action: "export" })).rejects.toThrow("identity-verification")
    expect(audits[0].outcome).toBe("failed")
  })

  it("refuses disclosure and deletion when the staff audit cannot persist", async () => {
    process.env.DATA_REQUEST_EXPORT_ENABLED = "true"
    const unavailable = { resolve: (key: string) => key === "staff" ? { createStaffAuditEntries: async () => { throw new Error("requester@example.com") } } : scope.resolve(key) }
    await expect(processDataRequest(unavailable, { ...input, action: "export", verification_reference: "case_example" })).rejects.toThrow("Staff audit unavailable")
    expect(performDeletion).not.toHaveBeenCalled()
  })

  it("CCPA5: refuses automated erasure even with a valid preview and enabled environment switch", async () => {
    process.env.DATA_REQUEST_DELETE_ENABLED = "true"
    const preview = await processDataRequest(scope, input)
    await expect(processDataRequest(scope, { ...input, action: "delete", verification_reference: "case_example", preview_token: "preview_token" in preview ? preview.preview_token : "" })).rejects.toThrow("Deletion is off")
    expect(performDeletion).not.toHaveBeenCalled()
    expect(audits.at(-1).outcome).toBe("failed")
  })

  it("writes started and completed audit entries around a deletion bound to a dry run", async () => {
    // Exercise the retained audit/recovery path in isolation from the closed production gate.
    jest.mocked(requestSettings).mockReturnValue({ export_enabled: false, deletion_enabled: true, staff_notes_included: false })
    const preview = await processDataRequest(scope, input)
    const token = "preview_token" in preview ? preview.preview_token : ""
    jest.mocked(performDeletion).mockImplementationOnce(async () => { expect(audits.at(-1).outcome).toBe("started") })
    await processDataRequest(scope, { ...input, action: "delete", verification_reference: "case_example", preview_token: token })
    expect(audits.at(-1).outcome).toBe("ok")
    expect(JSON.stringify(audits)).not.toContain("case_example")
  })

  it("records a partial failure without propagating database personal data", async () => {
    // Exercise the retained audit/recovery path in isolation from the closed production gate.
    jest.mocked(requestSettings).mockReturnValue({ export_enabled: false, deletion_enabled: true, staff_notes_included: false })
    const preview = await processDataRequest(scope, input)
    jest.mocked(performDeletion).mockRejectedValueOnce(new Error("requester@example.com"))
    await expect(processDataRequest(scope, { ...input, action: "delete", verification_reference: "case_example", preview_token: "preview_token" in preview ? preview.preview_token : "" })).rejects.toThrow("Data request failed")
    expect(audits.at(-1).outcome).toBe("failed")
    expect(JSON.stringify(audits)).not.toContain("requester@example.com")
  })
})
