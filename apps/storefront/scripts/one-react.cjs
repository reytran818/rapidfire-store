// Makes `react` and `react-dom` resolve to the storefront's own copies (19.x).
//
// Why: the monorepo root pins react@18.3.1 (the Medusa admin needs it), so npm
// hoists `next` to the root, where its pages-router renderer (the built-in
// /_error page that `next build` prerenders as /404 and /500) finds React 18
// while the app is compiled against React 19. The build then dies with
// "Minified React error #31". Preloading this file with NODE_OPTIONS=--require
// (the `build` and `start` scripts do) points those requires at the storefront's
// React. Remove it if the root ever stops pinning React 18.
const Module = require("module")
const path = require("path")

const dir = path.resolve(__dirname, "..")
const original = Module._resolveFilename

Module._resolveFilename = function (request, parent, ...rest) {
  if (/^react(-dom)?(\/|$)/.test(request)) {
    try {
      return require.resolve(request, { paths: [dir] })
    } catch {
      // fall through to the normal resolution
    }
  }
  return original.call(this, request, parent, ...rest)
}
