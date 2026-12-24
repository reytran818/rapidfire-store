"use strict"

// Webpack loader for the browser build: applies react-dom-replay-patch.cjs to the bundled React DOM client.
const { patchReplayHydration } = require("./react-dom-replay-patch.cjs")

module.exports = function reactDomReplayLoader(source) {
  return patchReplayHydration(source)
}
