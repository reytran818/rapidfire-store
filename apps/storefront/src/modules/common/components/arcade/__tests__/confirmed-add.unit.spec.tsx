import { renderToStaticMarkup } from "react-dom/server"
import ConfirmedAdd from "../confirmed-add"

it.each([false, undefined])("renders no success decoration without confirmation (%s)", confirmed => {
  expect(renderToStaticMarkup(<ConfirmedAdd confirmed={confirmed} from={{ x: 20, y: 40 }} to={{ x: 80, y: 10 }} />)).toBe("")
})

it("renders one decorative shared bolt after confirmation without an announcement", () => {
  const html = renderToStaticMarkup(<ConfirmedAdd confirmed from={{ x: 20, y: 40 }} to={{ x: 80, y: 10 }} />)
  expect(html).toContain('data-rf-add-confirmed="true"')
  expect(html).toContain('aria-hidden="true"')
  expect(html.match(/<svg/g)).toHaveLength(1)
  expect(html).toContain("--rf-flight-from-x:20px")
  expect(html).toContain("--rf-flight-to-y:10px")
  expect(html).not.toMatch(/role=|aria-live|<img|<button/)
})

it("omits decoration when its anchor geometry is invalid", () => {
  const html = renderToStaticMarkup(<ConfirmedAdd confirmed from={{ x: NaN, y: 40 }} to={{ x: 80, y: Infinity }} />)
  expect(html).toBe("")
})
