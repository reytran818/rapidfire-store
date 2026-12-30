// The real `server-only` package throws on import, because only Next's server build resolves it to an empty file.
// A unit test runs in plain Node, so every test file gets the same empty stand-in here and the result no longer
// depends on which test file ran first in the same process. That a client component cannot reach server-only code
// is still checked: `src/lib/util/__tests__/server-only-boundary.unit.spec.ts` (and the production build).
jest.mock("server-only", () => ({}), { virtual: true })
