"use strict"

// Webpack loader for the browser build: applies next-action-queue-patch.cjs to the app router's action queue.
const { patchActionQueue } = require("./next-action-queue-patch.cjs")

module.exports = function nextActionQueueLoader(source) {
  return patchActionQueue(source)
}
