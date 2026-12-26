import { guestOf } from "../customer-binding"

const taken = () => new Error("Customer with email: ana@example.com, has_account: false, already exists.")

type Row = { id: string; email: string; has_account: boolean }

/** The customers of a store. A new one is there a moment after it was asked for, and an email has one guest and one account only, as in the database. */
const store = (delay = 0) => {
  const rows: Row[] = []
  return {
    rows,
    listCustomers: jest.fn(async (asked: Partial<Row>) => rows.filter((row) => Object.entries(asked).every(([key, value]) => row[key as keyof Row] === value))),
    createCustomers: jest.fn(async (asked: Omit<Row, "id">) => {
      await new Promise((done) => setTimeout(done, delay))
      if (rows.some(({ email, has_account }) => email === asked.email && has_account === asked.has_account)) throw taken()
      const row = { id: `cus_${rows.length + 1}`, ...asked }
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
    expect(guest).toEqual({ id: "cus_2", email: "ana@example.com", has_account: false })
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
