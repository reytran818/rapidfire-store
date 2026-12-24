// Per-file setup for TEST_TYPE=integration:http (see http-env.js for why).
// The runner restores the database before every test by cancelling and terminating every process connected to it.
// Autovacuum workers run as superuser, so for a role without SUPERUSER that step fails at random with "permission
// denied to cancel query". Only the runner's two signal queries are narrowed to client backends; DROP DATABASE and
// CREATE DATABASE ... TEMPLATE stop autovacuum workers themselves. Every other query passes through unchanged.
const { Client } = require("@medusajs/framework/pg")
const { restrictSignalQuery } = require("./http-env")

if (!Client.prototype.__rfSignalQueryNarrowed) {
  const query = Client.prototype.query
  Client.prototype.query = function (config, ...rest) {
    return query.call(this, typeof config === "string" ? restrictSignalQuery(config) : config, ...rest)
  }
  Object.defineProperty(Client.prototype, "__rfSignalQueryNarrowed", { value: true })
}
