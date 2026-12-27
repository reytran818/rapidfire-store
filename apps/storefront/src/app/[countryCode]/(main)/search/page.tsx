import { smartSearchServer } from "@lib/data/smart-search-server"
import SearchHitCard from "@modules/layout/components/search/hit-card"
import { SearchIcon } from "@modules/design/components/icons"
import { Metadata } from "next"

type Props = {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{ q?: string | string[]; page?: string | string[] }>
}

export const metadata: Metadata = {
  title: "Search",
  robots: { index: false },
}

const PAGE_SIZE = 48
const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value

/** The shareable, no-JavaScript twin of the search panel, using the same uncached endpoint. */
export default async function SearchPage(props: Props) {
  const [{ countryCode }, params] = await Promise.all([props.params, props.searchParams])
  const query = (first(params.q) ?? "").trim().slice(0, 120)
  const requestedPage = Number(first(params.page) ?? 1)
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 && requestedPage <= 44739243 ? requestedPage : 1
  const offset = (page - 1) * PAGE_SIZE
  const result = query.length >= 2 ? await smartSearchServer(query, { limit: PAGE_SIZE, offset }).catch(() => null) : null
  const href = (next: number) => `/${countryCode}/search?q=${encodeURIComponent(query)}&page=${next}`
  const linkClass = "inline-flex min-h-11 items-center rounded-btn border border-hairline-strong px-4 text-body font-medium hover:bg-panel-raised"

  return (
    <div className="rf-search-page content-container py-6" data-testid="search-page" data-clarity-mask="True">
      <h1 className="font-display text-display font-semibold">
        {query ? `Results for “${query}”` : "Search"}
      </h1>
      <form role="search" aria-label="Search products" action={`/${countryCode}/search`} className="rf-catalog-search mt-4">
        <label>
          <span className="sr-only">Name or brand. Search products</span>
          <SearchIcon size={20} />
          <input type="search" name="q" placeholder="Name or brand" defaultValue={query} maxLength={120} minLength={2} required autoComplete="off" enterKeyHint="search" />
        </label>
        <button type="submit">Search</button>
      </form>
      {query.length < 2 ? (
        <p className="mt-2 text-body text-fg-muted">Enter at least two characters.</p>
      ) : !result ? (
        <p className="mt-2 text-body text-fg-muted" role="alert">Search didn’t load. Select Search to retry.</p>
      ) : (
        <>
          {result.explanation && <p className="mt-2 text-body font-medium">{result.explanation}</p>}
          <p className="mt-2 text-body text-fg-muted" data-testid="search-count">
            {result.hits.length ? `${offset + 1}–${offset + result.hits.length} of ` : ""}{result.total} result{result.total === 1 ? "" : "s"}
          </p>
          {result.hits.length === 0 ? (
            <div className="flex flex-wrap items-center gap-4 py-8" data-rf-accent="empty">
              <p className="text-prose">
                {result.total > 0 ? "This page is empty." : "Try one word like “flower” or just the brand."}
              </p>
              {page > 1 && <a href={href(1)} className={linkClass}>Back to page 1</a>}
              <a href={`/${countryCode}/store`} className={linkClass}>Browse all</a>
            </div>
          ) : (
            <>
              <h2 className="sr-only">Products</h2>
              <ul className="rf-search-grid mt-6 grid gap-4">
                {result.hits.map((hit, index) => (
                  <li key={hit.id}>
                    <SearchHitCard hit={hit} priority={index === 0} eager={index < 12} />
                  </li>
                ))}
              </ul>
              {(page > 1 || offset + result.hits.length < result.total) && (
                <nav aria-label="Search pages" className="mt-8 flex flex-wrap items-center justify-between gap-4">
                  {page > 1 && <a href={href(page - 1)} className={linkClass}>Previous page</a>}
                  {offset + result.hits.length < result.total && <a href={href(page + 1)} className={`${linkClass} ml-auto`}>Next page</a>}
                </nav>
              )}
            </>
          )}
        </>
      )}
    </div>
  )
}
