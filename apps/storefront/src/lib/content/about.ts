import { type ContactInfo } from "./contact"
import { type PaymentKind } from "./facts"
import { type Section, link, list, p, placeholder } from "./placeholder"

// About (parity M4). The old About page carried claims nobody could verify (retention figures, awards). None of that
// is ported. What is stated here is what the store itself does; the story, the licence and any claim are the
// owner's to supply.

export function buildAbout(input: { categories: string[]; payments: PaymentKind[]; contact: ContactInfo }): Section[] {
  const sections: Section[] = [
    {
      id: "who",
      heading: "Who we are",
      blocks: [placeholder("Owner: a short, true description of the business and its story. No awards, rankings, retention figures or health claims unless they can be documented.")],
    },
  ]
  if (input.categories.length) {
    sections.push({
      id: "menu",
      heading: "What we sell",
      blocks: [p(`The menu covers ${input.categories.join(", ")}.`), link("/store", "Browse the menu")],
    })
  }
  sections.push({
    id: "how",
    heading: "How ordering works",
    blocks: [
      list([
        "Browse the menu and add what you want to your cart.",
        "Check out as a guest or with an account. You confirm you are 21 or older before an order can be placed.",
        "Pick a payment method and review every cost before you pay.",
      ]),
      link("/help", "Help and frequently asked questions"),
    ],
  })
  sections.push({
    id: "licence",
    heading: "Licensing",
    blocks: [placeholder("Owner: licence type and number, issuing authority, and the business name and address as they appear on the licence.")],
  })
  if (input.contact.channels.length) {
    sections.push({
      id: "contact",
      heading: "Contact",
      blocks: [list(input.contact.channels.map((c) => `${c.label}: ${c.display}`)), ...(input.contact.hours ? [p(`Hours: ${input.contact.hours}`)] : [])],
    })
  }
  return sections
}
