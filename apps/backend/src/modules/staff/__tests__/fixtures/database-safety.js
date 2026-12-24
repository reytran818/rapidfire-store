// Parent and subprocess must use the same explicit authorization and isolated-schema rules.
function validateStaffTestDatabase(connection, authorizedDatabase, schema) {
  let url
  try { url = new URL(connection) } catch { throw new Error("Refusing an invalid test database") }
  if (url.search || url.hash || !["postgres:", "postgresql:"].includes(url.protocol) || !/^rl_[a-z0-9_]+$/.test(authorizedDatabase || "") || url.hostname !== "127.0.0.1" ||
      (url.port && url.port !== "5432") || url.pathname !== `/${authorizedDatabase}` ||
      !/^staff_(?:dispatch|guard)_test_[0-9]+$/.test(schema || "")) {
    throw new Error("Refusing a database or schema outside explicit test authorization")
  }
}
module.exports = { validateStaffTestDatabase }
