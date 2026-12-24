// Global setup for TEST_TYPE=integration:modules. Jest runs it before any test file, so before any spec connects.
// The module test runner creates the database it is given (ensureDatabase) and clears it with DROP SCHEMA ... CASCADE
// (on "public" for the affiliate and writer-guard specs), so every name this project can touch from DB_TEMP_NAME must
// be a throwaway rf_itest_ name and never the application database: the base name and its _cart, _customer and _order
// copies (moduleIntegrationDbNames). tempDbNameProblem also refuses a base name that any application database name
// starts with, so a derived name a future spec adds is covered even before it is added to that list. Suites that use DATABASE_URL instead (the STAFF_DATABASE_TESTS staff suites, the
// recommendations migration) keep their own checks; DB_TEMP_NAME must still be set to a throwaway name to run them
// through this project. Opens no connection and never prints a password or a connection URL.
const { moduleIntegrationDbNames, tempDbNameProblem } = require("./http-env")

module.exports = async function modulesPreflight() {
  const fail = (why) => {
    throw new Error(
      `integration:modules preflight: ${why}\n` +
        "  The module runner creates the databases it is given and drops their schema, so DB_TEMP_NAME must be a throwaway\n" +
        "  name such as rf_itest_<lane> (the writer-guard specs add _cart, _customer and _order). Never a lane or store database.\n" +
        "  Recipe: AGENTS.md, \"Backend workflow integration stage\"."
    )
  }
  const base = process.env.DB_TEMP_NAME
  if (!base) fail("DB_TEMP_NAME is not set (a disposable database name, for example rf_itest_<lane>)")
  const baseProblem = tempDbNameProblem(base)
  if (baseProblem) fail(`refused before any connection: ${baseProblem}`)
  const problems = moduleIntegrationDbNames(base).slice(1).map((n) => tempDbNameProblem(n)).filter(Boolean)
  if (problems.length) fail(`refused before any connection: ${problems.join("; ")}`)
}
