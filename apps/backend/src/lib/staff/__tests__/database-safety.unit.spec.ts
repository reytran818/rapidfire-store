import { validateStaffTestDatabase } from "../../../modules/staff/__tests__/fixtures/database-safety"

it("accepts the explicitly authorized loopback lane database and isolated schema", () => {
  expect(() => validateStaffTestDatabase("postgres://test@127.0.0.1:5432/rl_fix_staff_10", "rl_fix_staff_10", "staff_dispatch_test_123")).not.toThrow()
})

it.each([
  ["postgres://test@127.0.0.1:5432/rl_fix_staff_6", "rl_fix_staff_10", "staff_dispatch_test_123"],
  ["postgres://test@127.0.0.1:5432/rl_fix_staff_10?database=store", "rl_fix_staff_10", "staff_dispatch_test_123"],
  ["http://127.0.0.1:5432/rl_fix_staff_10", "rl_fix_staff_10", "staff_dispatch_test_123"],
  ["postgres://test@localhost:5432/rl_fix_staff_10", "rl_fix_staff_10", "staff_dispatch_test_123"],
  ["postgres://test@127.0.0.1:5432/store", "store", "staff_dispatch_test_123"],
  ["postgres://test@127.0.0.1:5432/rl_fix_staff_10", undefined, "staff_dispatch_test_123"],
  ["postgres://test@127.0.0.1:5432/rl_fix_staff_10", "rl_fix_staff_10", "public"],
])("refuses mismatched authorization, nonloopback, store databases and unsafe schemas", (url, database, schema) => {
  expect(() => validateStaffTestDatabase(url, database, schema)).toThrow(/Refusing/)
})
