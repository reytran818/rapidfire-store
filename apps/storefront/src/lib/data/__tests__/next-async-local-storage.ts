// The Next server installs AsyncLocalStorage on globalThis before any of its modules load (node-environment). A test
// that loads Next's real server modules imports this file first.
import { AsyncLocalStorage } from "node:async_hooks"
;(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage = AsyncLocalStorage
