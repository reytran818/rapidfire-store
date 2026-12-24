import { catalogSqlFixture } from "./catalog-sql-fixture"

jest.setTimeout(180_000)

it("reuses the SQL engine while rolling every fixture's catalog changes back", async () => {
  const first = await catalogSqlFixture()
  try {
    await first.pg.exec("update product set title = 'Changed fixture'")
  } finally {
    await first.close()
  }

  const second = await catalogSqlFixture()
  try {
    expect(second.pg === first.pg).toBe(true)
    expect((await second.pg.query("select title from product")).rows).toEqual([{ title: "Flower" }])
  } finally {
    await second.close()
  }
})
