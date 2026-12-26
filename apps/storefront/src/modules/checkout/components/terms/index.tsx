import LocalizedClientLink from "@modules/common/components/localized-client-link/outer"

/** A page of `LEGAL_PAGES`, under its name there. In a new tab, because a press on it must not cost what was typed. */
const Page = ({ slug, children }: { slug: string; children: string }) => (
  <LocalizedClientLink fullNavigation href={`/legal/${slug}`} target="_blank" className="underline underline-offset-2">
    {children}
    <span className="sr-only"> (opens in a new tab)</span>
  </LocalizedClientLink>
)

/** What a shopper agrees to with the last press, in the words of the button. */
const Terms = ({ verb }: { verb: string }) => (
  <p id="checkout-terms" className="text-note text-fg-muted">
    By clicking {verb}, you confirm that you have read, understand and accept our <Page slug="terms">Terms of service</Page> and our{" "}
    <Page slug="shipping-returns">Shipping and returns</Page> policy, and acknowledge that you have read our{" "}
    <Page slug="privacy">Privacy policy</Page>.
  </p>
)

export default Terms
