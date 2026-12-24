import { loadCustomerEmailStatus } from "../customer-status"
import { fakeContainer } from "./fakes"
import { fakeLifecycleService } from "./lifecycle-fakes"
import { suppressionHash } from "../suppression-hash"

it("reads current consent and erasure suppression without creating a preference or returning an address", async () => {
  const { service: lifecycle } = fakeLifecycleService()
  await lifecycle.createEmailPreferences({ email: "buyer@example.com", customer_id: "cus_test", marketing: "confirmed" })
  await lifecycle.createEmailSuppressions({ email: suppressionHash("buyer@example.com"), reason: "manual" })
  const { container } = fakeContainer({ customers: [{ id: "cus_test", email: "Buyer@example.com" }] } as never, undefined, { emailLifecycle: lifecycle })
  expect(await loadCustomerEmailStatus(container, "cus_test")).toEqual({ customer_id: "cus_test", marketing: "confirmed", suppressed: true })
  expect(await lifecycle.listEmailPreferences({})).toHaveLength(1)
})

it("reports no consent when a customer has no preference, and null for a missing customer", async () => {
  const { service: lifecycle } = fakeLifecycleService()
  const { container } = fakeContainer({ customers: [{ id: "cus_test", email: "buyer@example.com" }] } as never, undefined, { emailLifecycle: lifecycle })
  expect(await loadCustomerEmailStatus(container, "cus_test")).toEqual({ customer_id: "cus_test", marketing: "none", suppressed: false })
  expect(await lifecycle.listEmailPreferences({})).toHaveLength(0)
  const missing = fakeContainer({}, undefined, { emailLifecycle: lifecycle })
  expect(await loadCustomerEmailStatus(missing.container, "cus_missing")).toBeNull()
})
