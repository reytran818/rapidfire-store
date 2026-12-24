// Marks a subtree for Microsoft Clarity's masking in the SERVER-rendered HTML, so the page is already
// masked before the first paint and before any script runs (Clarity honours data-clarity-mask on
// an ancestor). Used on account, checkout, order, cart, verify-account, octopay and search
// pages and on the search panel. The tracking engine also stops Clarity on those paths; this is the
// guard that does not depend on JavaScript timing. `display: contents` keeps the layout unchanged.
export default function ClarityMask({ children }: { children: React.ReactNode }) {
  return (
    <div data-clarity-mask="True" className="contents">
      {children}
    </div>
  )
}
