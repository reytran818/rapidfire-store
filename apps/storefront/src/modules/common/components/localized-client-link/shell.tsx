"use client"

// The same link as ./index, under a separate client reference for the server components the (main)
// layout renders (nav and footer). Next merges the client manifests of every entry at the root level
// (the (main) layout, the home page and the not-found pages beside them) into each (main) page's map,
// and the last entry that references a shared client module decides which chunks the browser loads
// for it. Sharing ./index with the home page made store load the home page's chunks (about 10 KB gzip)
// for the layout's link. See next.config.js "catalogShell" and scripts/measure-route-groups.mjs.
export { default } from "./index"
