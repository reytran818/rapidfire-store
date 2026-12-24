import { FACTS_SQL } from "../facts"
import { orderVersionFixture } from "./order-version-fixture"

jest.setTimeout(120_000)

it.each([
  ["item adjustments", "insert into order_line_item_adjustment values ('item_fixture',5,1,null)", "promotion_discount"],
  ["shipping adjustments", "insert into order_shipping_method_adjustment values ('ship_fixture',5,1,null)", "shipping"],
  ["payment discount", "insert into order_credit_line values ('ord_fixture','payment_method_discount',5,1,null)", "payment_discount"],
  ["payment fee", "insert into order_credit_line values ('ord_fixture','payment_method_fee',-5,1,null)", "pm_fee"],
  ["store credit", "insert into order_credit_line values ('ord_fixture','store-credit',5,1,null)", "store_credit"],
])("reports an empty current replacement for %s", async (_name, seed, column) => {
  const db = await orderVersionFixture()
  try {
    await db.exec(seed)
    const { rows } = await db.query<Record<string, unknown>>(FACTS_SQL)
    expect(Number(rows[0][column])).toBe(column === "shipping" ? 10 : 0)
    expect(Number(rows[0].items)).toBe(20)
    expect(Number(rows[0].tax)).toBe(6)
    expect(Number(rows[0].pm_discount)).toBe(0)
  } finally { await db.close() }
})

it("uses only exact current adjustments and credits in the money split and tax base", async () => {
  const db = await orderVersionFixture()
  try {
    await db.exec(`
      insert into order_line_item_adjustment values ('item_fixture',8,1,null), ('item_fixture',5,2,null),
        ('item_fixture',9,3,null), ('item_fixture',7,2,'2026-10-03');
      insert into order_shipping_method_adjustment values ('ship_fixture',6,1,null), ('ship_fixture',2.5,2,null),
        ('ship_fixture',9,3,null), ('ship_fixture',7,2,'2026-10-03');
      insert into order_credit_line values ('ord_fixture','payment_method_discount',8,1,null),
        ('ord_fixture','payment_method_discount',1,2,null), ('ord_fixture','payment_method_discount',9,3,null),
        ('ord_fixture','payment_method_discount',7,2,'2026-10-03'), ('ord_fixture','payment_method_fee',-2,2,null),
        ('ord_fixture','store-credit',3,2,null);
      insert into order_summary values ('ord_fixture','{"original_order_total":99}',3,null);
    `)
    const { rows } = await db.query<Record<string, unknown>>(FACTS_SQL)
    for (const [key, want] of Object.entries({ items: 15, shipping: 7.5, tax: 4.5, promotion_discount: 5,
      payment_discount: 1, pm_discount: 1, pm_fee: -2, store_credit: 3, total: 30 })) {
      expect([key, Number(rows[0][key])]).toEqual([key, want])
    }
  } finally { await db.close() }
})

it("reads the summary at the order version even when a later summary exists", async () => {
  const db = await orderVersionFixture()
  try {
    await db.exec(`insert into order_summary values ('ord_fixture','{"original_order_total":99}',3,null)`)
    const { rows } = await db.query<Record<string, unknown>>(FACTS_SQL)
    expect(Number(rows[0].total)).toBe(30)
  } finally { await db.close() }
})
