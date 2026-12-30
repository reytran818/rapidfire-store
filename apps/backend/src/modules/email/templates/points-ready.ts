import { renderDocument, type Brand, type MarketingFooter } from "./layout"

export function renderPointsReady(brand: Brand, marketing: MarketingFooter) {
  return renderDocument({
    subject: "Your points are ready",
    preheader: "Your store credit balance has changed.",
    heading: "Your points are ready",
    blocks: [
      { type: "p", text: "We added points to your store credit. Every 100 points is worth $1.00. Check your balance to see how much you can use." },
      { type: "button", label: "View balance", url: brand.storefrontUrl + "/us/account" },
      { type: "p", text: "For adults 21+ only." },
    ],
    marketing,
  }, brand)
}
