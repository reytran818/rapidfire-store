/** @jest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server"
import ContentPage from "../content-page"

jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))

const sections = Array.from({ length: 5 }, (_, i) => ({
  id: `policy-${i}`,
  heading: `Policy section ${i}`,
  blocks: [{ kind: "p" as const, text: `Existing policy text ${i}.` }],
}))

function render(sectionsToShow = sections, editorialSplit = false) {
  const host = document.createElement("div")
  host.innerHTML = renderToStaticMarkup(
    <ContentPage title="Test policy" sections={sectionsToShow} editorialSplit={editorialSplit}>
      <p>Existing policy controls</p>
    </ContentPage>
  )
  return host
}

it("places jump navigation before one reading column with its original anchor targets and controls", () => {
  const host = render()
  const nav = host.querySelector('nav[aria-label="On this page"]')!
  const reading = nav.nextElementSibling!
  const links = Array.from(nav.querySelectorAll("a"))

  expect(links.map((link) => link.getAttribute("href"))).toEqual(sections.map(({ id }) => `#${id}`))
  expect(Array.from(reading.querySelectorAll("section")).map(({ id }) => id)).toEqual(sections.map(({ id }) => id))
  for (const { id, heading, blocks } of sections) {
    const section = reading.querySelector(`#${id}`)!
    expect(section.querySelector(`#${section.getAttribute("aria-labelledby")}`)?.textContent).toBe(heading)
    expect(section.querySelector("p")?.textContent).toBe(blocks[0].text)
  }
  expect(reading.lastElementChild?.textContent).toBe("Existing policy controls")
})

it("aligns the editorial masthead and article within a single shared container", () => {
  const host = render(sections.slice(0, 4), true)
  const container = host.querySelector(".content-container")!

  expect(host.querySelectorAll(".content-container")).toHaveLength(1)
  expect(container.firstElementChild?.querySelector("h1")?.textContent).toBe("Test policy")
  expect(container.lastElementChild?.querySelector("section")?.id).toBe("policy-0")
  expect(host.querySelector("nav")).toBeNull()
})
