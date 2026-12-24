"use strict"

/**
 * Build-time fix for a hydration bug in the React DOM client that Next 15.5.24 bundles (19.2 canary).
 *
 * While hydrating, React claims a server element for a host fiber (the shell's <footer>) and moves its hydration
 * cursor to that element's first child. If the fiber's children then suspend on an RSC row that has not arrived yet
 * (Flight defers the later parts of any row over 3200 bytes into separate `$L` rows, and on a streamed page their
 * inline scripts can still be unparsed when hydration starts), React replays the fiber once the row arrives. The
 * replay does not rewind the cursor, so React tries to claim <footer> while pointing at the footer's first child:
 * error #418 at the root, the whole page is thrown away and client-rendered, and the streamed `$RC` scripts then fail
 * on the removed placeholders ("Cannot read properties of null (reading 'parentNode')").
 *
 * The patch rewinds the cursor before the replay: the element claimed in the first attempt becomes the next hydratable
 * instance again and the hydration parent goes back to the nearest host ancestor, which is exactly the state before
 * the first claim. Nothing else changes. See DECISIONS.md "Rewind the hydration cursor when React replays a host
 * component" and docs/tech-debt.md.
 */

// replayBeginWork / replaySuspendedUnitOfWork: `case 5: resetHooksOnUnwind(<fiber>); default:` (development,
// production and profiling builds keep these names; the minifier runs after this transform).
const ANCHOR = /case 5:(\s*)resetHooksOnUnwind\(([A-Za-z_$][\w$]*)\);(\s*)default:/g
const MARKER = "/* rf: rewind hydration cursor on host replay */"

/** Returns the patched source. Throws when the anchor is not found exactly once, so a React upgrade fails the build. */
function patchReplayHydration(source) {
  if (source.includes(MARKER)) return source
  const matches = source.match(ANCHOR) || []
  if (matches.length !== 1) {
    throw new Error(
      `react-dom-replay-patch: expected exactly one host-component replay branch, found ${matches.length}. ` +
        "The bundled React DOM changed: check whether the replay hydration bug is fixed upstream and update or remove the patch."
    )
  }
  for (const name of ["isHydrating", "nextHydratableInstance", "popToNextHostParent"]) {
    if (!new RegExp(`\\b${name}\\b`).test(source)) {
      throw new Error(`react-dom-replay-patch: ${name} is missing from the bundled React DOM; update or remove the patch.`)
    }
  }
  return source.replace(ANCHOR, (_m, ws1, fiber, ws2) =>
    `case 5:${ws1}resetHooksOnUnwind(${fiber});${ws1}${MARKER}${ws1}` +
      `isHydrating && null === current && null !== ${fiber}.stateNode && ` +
      `((nextHydratableInstance = ${fiber}.stateNode), popToNextHostParent(${fiber}));${ws2}default:`
  )
}

/** The React DOM client builds Next resolves for the browser (app router, stable and experimental channels). */
const CLIENT_BUILD = /[\\/]next[\\/]dist[\\/]compiled[\\/]react-dom(?:-experimental)?[\\/]cjs[\\/]react-dom-(?:client\.(?:development|production)|profiling\.(?:development|profiling))\.js$/

module.exports = { patchReplayHydration, CLIENT_BUILD, MARKER }
