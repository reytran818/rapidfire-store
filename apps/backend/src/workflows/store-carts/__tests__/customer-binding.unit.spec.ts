import { guestOf } from "../customer-binding"

const taken = () => new Error("Customer with email: ana@example.com, has_account: false, already exists.")

/** The customers of a store. A new one is there a moment after it was asked for, and an email has one guest only, as in the database. */
const store = (delay = 0) => {
  const rows: { id: string; email: string; has_account: boolean }[] = []
  return {
    rows,
    listCustomers: jest.fn(async ({ email }: { email: string }) => rows.filter((row) => row.email === email && !row.has_account)),
    createCustomers: jest.fn(async ({ email }: { email: string }) => {
      await new Promise((done) => setTimeout(done, delay))
      if (rows.some((row) => row.email === email && !row.has_account)) throw taken()
      const row = { id: `cus_${rows.length + 1}`, email, has_account: false }
      rows.push(row)
      return row
    }),
  }
}

describe("the guest of an email", () => {
  it("is made once and used again, and never is an account of the same email", async () => {
    const customers = store()
    customers.rows.push({ id: "cus_account", email: "ana@example.com", has_account: true })
    const guest = await guestOf(customers as never, "ana@example.com")
    expect(guest.id).toBe("cus_2")
    expect(await guestOf(customers as never, "ana@example.com")).toBe(guest)
    expect(customers.createCustomers).toHaveBeenCalledTimes(1)
  })

  it("is one and the same for three carts that ask in the same instant", async () => {
    const customers = store(5)
    const guests = await Promise.all([1, 2, 3].map(() => guestOf(customers as never, "ana@example.com")))
    expect(guests.map(({ id }) => id)).toEqual(["cus_1", "cus_1", "cus_1"])
    expect(customers.createCustomers).toHaveBeenCalledTimes(3)
  })

  it("is not made up when the database refuses for another reason", async () => {
    const customers = store()
    customers.createCustomers.mockRejectedValueOnce(new Error("no database"))
    await expect(guestOf(customers as never, "ana@example.com")).rejects.toThrow("no database")
  })
})
