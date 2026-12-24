import { renderToStaticMarkup } from "react-dom/server"
import { Fragment } from "react"
import ArcadeBoundary, { browsingLevel, previewRobots, StreamedRoute } from "../boundary"

const originalDemo = process.env.NEXT_PUBLIC_DEMO_MODE

afterEach(() => {
  if (originalDemo === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE
  else process.env.NEXT_PUBLIC_DEMO_MODE = originalDemo
})

it.each([undefined, "", "false", "TRUE", "1"])("keeps unapproved live treatment at level 1 (%s)", flag => {
  if (flag === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE
  else process.env.NEXT_PUBLIC_DEMO_MODE = flag
  expect(browsingLevel()).toBe("1")
  expect(previewRobots()).toBeUndefined()
})

it("permits the selected browsing level only in the existing demo preview", () => {
  process.env.NEXT_PUBLIC_DEMO_MODE = "true"
  expect(browsingLevel()).toBe("2")
  expect(previewRobots()).toEqual({ index: false, follow: false })
})

it("keeps private routes calm even inside a level 2 preview", () => {
  process.env.NEXT_PUBLIC_DEMO_MODE = "true"
  const html = renderToStaticMarkup(<ArcadeBoundary><h1>Account</h1></ArcadeBoundary>)
  expect(html).toContain('data-rf-arcade="1"')
  expect(html).toContain("<h1>Account</h1>")
  expect(html).not.toContain('data-rf-arcade="2"')
})

it("keeps streamed route content at its existing host depth", () => {
  const html = renderToStaticMarkup(<main><ArcadeBoundary><h1>Account</h1></ArcadeBoundary></main>)
  expect(html).toContain("<h1>Account</h1></main>")
  expect(html).toContain('data-rf-arcade-route="1"')
})

it("gives async route replay its own React fiber without adding HTML", () => {
  const child = <h1>Account</h1>
  const route = StreamedRoute({ children: child })
  expect(route.type).toBe(Fragment)
  expect(route.key).not.toBeNull()
  expect(renderToStaticMarkup(<main>{route}</main>)).toBe("<main><h1>Account</h1></main>")
})
