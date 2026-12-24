// Read every row of a list, page by page, until a short page comes back. A fixed `take` cap silently drops rows once
// the table grows past it (certificate readings are never deleted), so no reader of the catalog uses one.
// Pure: the caller supplies the page fetcher.

export const PAGE_SIZE = 1000

export async function readAllPages<T>(fetchPage: (skip: number, take: number) => Promise<T[]>, pageSize = PAGE_SIZE): Promise<T[]> {
  const out: T[] = []
  for (let skip = 0; ; skip += pageSize) {
    const page = await fetchPage(skip, pageSize)
    out.push(...page)
    if (page.length < pageSize) return out
  }
}
