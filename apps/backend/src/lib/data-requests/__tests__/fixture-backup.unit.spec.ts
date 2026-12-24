import { randomBytes } from "node:crypto"
import { laneBackupEnv } from "../fixture-backup"

describe("lane fixture backups", () => {
  it("passes the database name and credentials as separate libpq environment fields", () => {
    const password = randomBytes(32).toString("base64")
    const result = laneBackupEnv(`postgres://fixture:${encodeURIComponent(password)}@127.0.0.1:5432/rl_data_requests_ccpa_3`)
    expect(result).toEqual({ PGHOST: "127.0.0.1", PGHOSTADDR: "127.0.0.1", PGPORT: "5432", PGDATABASE: "rl_data_requests_ccpa_3", PGUSER: "fixture", PGPASSWORD: password })
    expect(result.PGDATABASE).not.toContain("://")
  })

  it.each(["postgres://fixture@127.0.0.1:5432/other", "postgres://fixture@example.com:5432/rl_data_requests_ccpa_3", "postgres://fixture@127.0.0.1:5433/rl_data_requests_ccpa_3"])("refuses a backup outside the assigned database", (url) => {
    expect(() => laneBackupEnv(url)).toThrow("lane database")
  })
})
