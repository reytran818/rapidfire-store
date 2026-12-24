import { COMPACT_REQUEST_CLASS, REQUEST_LABEL } from "../idle"

// A native button draws at font width 100% while a div inherits the page's 112%, which wrapped the idle twin one line
// earlier than the real button (docs/tech-debt.md item 22). The heights are compared in a browser by idle.browser.spec.mjs;
// this guards the class that makes them equal and that the twin and the button share one source.
it("pins the font width so a div twin breaks lines like the native button", () => {
  expect(COMPACT_REQUEST_CLASS).toContain("[font-stretch:100%]")
  expect(COMPACT_REQUEST_CLASS).toMatch(/min-h-11/)
  expect(REQUEST_LABEL).toBe("Email me when it's back")
})
