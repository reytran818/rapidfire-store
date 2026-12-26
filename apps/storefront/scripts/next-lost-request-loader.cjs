"use strict"

// Webpack loader for the browser build: applies next-lost-request-patch.cjs to the app router's page requests.
const { patchLostRequest } = require("./next-lost-request-patch.cjs")

module.exports = function nextLostRequestLoader(source) {
  return patchLostRequest(source)
}
