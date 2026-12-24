// Loaded before either service or the fixture bridge. Block sockets before DNS or connection.
require("./database.cjs").installDatabaseGuards()
const net = require("node:net")
const path = require("node:path")
const { allowedDestination, artifacts } = require("./safety.cjs")
const original = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (typeof options === "object" && options.path) {
    const relative = path.relative(artifacts, path.resolve(options.path))
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("E2E blocked an unrelated Unix socket")
    return original.apply(this, args)
  }
  const port = typeof options === "object" ? options.port : options
  const host = typeof options === "object" ? options.host || "localhost" : typeof args[1] === "string" ? args[1] : "localhost"
  if (!allowedDestination(host, port, true)) throw new Error("E2E blocked an outbound socket")
  return original.apply(this, args)
}

const fetchOriginal = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url)
  if (!allowedDestination(url.hostname, url.port || (url.protocol === "https:" ? 443 : 80))) {
    return Promise.reject(new Error("E2E blocked an outbound fetch"))
  }
  return fetchOriginal(input, init)
}
