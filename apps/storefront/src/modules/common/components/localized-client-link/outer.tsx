"use client"

// The same link as ./index, under a separate client reference for the root-level layouts of the
// checkout and bare route groups and for the not-found pages beside them. Next merges the client
// manifests of every entry at that level (the (main) layout and home page included), and the last
// entry that references a shared client module decides which chunks the browser loads for it.
// Sharing ./index with the (main) layout let checkout and bare pages load the (main) shell (and
// (main) pages load checkout chunks), depending on build order. See next.config.js "catalogShell".
export { default } from "./index"
