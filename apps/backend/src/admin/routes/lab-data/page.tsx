import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ArrowDownTray, ArrowUpTray, Beaker, PencilSquare } from "@medusajs/icons"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import {
  Button,
  Container,
  DropdownMenu,
  Heading,
  IconButton,
  Input,
  Select,
  Table,
  Text,
  toast,
} from "@medusajs/ui"
import { useEffect, useState } from "react"
import { CoaBulkModal } from "../../components/lab-data/coa-bulk-modal"
import { CompletenessBadges } from "../../components/lab-data/completeness-badges"
import { ImportHistory } from "../../components/lab-data/import-history"
import { LabEditDrawer } from "../../components/lab-data/lab-edit-drawer"
import { LabHelp } from "../../components/lab-data/lab-help"
import { UploadModal } from "../../components/lab-data/upload-modal"
import { downloadTemplate, listProducts } from "../../lib/lab-api"
import { formatDateTime, PHOTO_STATE_LABEL, potencySummary, SOURCE_LABEL } from "../../lib/lab-format"
import type { LabProduct, MissingFilter } from "../../lib/lab-types"

const PAGE_SIZE = 25
const ALL = "all"

const MISSING_OPTIONS: Array<{ value: MissingFilter; label: string }> = [
  { value: "thc", label: "Missing THC / CBD" },
  { value: "effects", label: "Missing effects" },
  { value: "terpenes", label: "Missing terpenes" },
  { value: "coa", label: "Missing COA" },
]

function readHelpPreference(): boolean {
  try {
    return window.localStorage.getItem("lab-data-help") !== "hidden"
  } catch {
    return true
  }
}

const LabDataPage = () => {
  const [search, setSearch] = useState("")
  const [query, setQuery] = useState("")
  const [category, setCategory] = useState(ALL)
  const [missing, setMissing] = useState<MissingFilter | typeof ALL>(ALL)
  const [page, setPage] = useState(0)
  const [editing, setEditing] = useState<LabProduct | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [coaOpen, setCoaOpen] = useState(false)
  const [showHelp, setShowHelp] = useState(readHelpPreference)

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim())
      setPage(0)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])

  const { data, isLoading, isError, error, isFetching } = useQuery({
    queryKey: ["lab-data", "products", { query, category, missing, page }],
    queryFn: () =>
      listProducts({
        q: query || undefined,
        category: category === ALL ? undefined : category,
        missing: missing === ALL ? undefined : missing,
        offset: page * PAGE_SIZE,
        limit: PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  })

  const toggleHelp = () => {
    const next = !showHelp
    setShowHelp(next)
    try {
      window.localStorage.setItem("lab-data-help", next ? "shown" : "hidden")
    } catch {
      // storage unavailable: the choice just is not remembered
    }
  }

  const summary = data?.summary
  const pageCount = data ? Math.max(1, Math.ceil(data.count / PAGE_SIZE)) : 1

  const stat = (label: string, value: number | undefined, filter?: MissingFilter) => (
    <button
      type="button"
      disabled={!filter}
      onClick={() => {
        if (filter) {
          setMissing(missing === filter ? ALL : filter)
          setPage(0)
        }
      }}
      className={`rounded-lg border px-4 py-3 text-left transition-colors ${
        filter ? "hover:bg-ui-bg-base-hover cursor-pointer" : "cursor-default"
      } ${filter && missing === filter ? "border-ui-border-interactive bg-ui-bg-highlight" : "bg-ui-bg-base"}`}
    >
      <Text size="xsmall" className="text-ui-fg-subtle">
        {label}
      </Text>
      <Text size="xlarge" weight="plus">
        {value ?? "-"}
      </Text>
    </button>
  )

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="divide-y p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4">
          <div>
            <Heading>Lab data</Heading>
            <Text size="small" className="text-ui-fg-subtle">
              THC, CBD, effects and terpenes taken from lab certificates (COAs). The store shows nothing until
              a value is entered here.
            </Text>
          </div>
          <div className="flex items-center gap-x-2">
            <Button variant="transparent" size="small" onClick={toggleHelp} aria-expanded={showHelp}>
              {showHelp ? "Hide help" : "Show help"}
            </Button>
            <DropdownMenu>
              <DropdownMenu.Trigger asChild>
                <Button variant="secondary" size="small">
                  <ArrowDownTray /> Download template
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                <DropdownMenu.Item
                  onClick={() => downloadTemplate(false).catch((e) => toast.error(e.message))}
                >
                  Blank template
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onClick={() => downloadTemplate(true).catch((e) => toast.error(e.message))}
                >
                  Current data (edit and re-upload)
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu>
            <Button variant="secondary" size="small" onClick={() => setCoaOpen(true)}>
              Read certificates
            </Button>
            <Button size="small" onClick={() => setUploadOpen(true)}>
              <ArrowUpTray /> Bulk upload
            </Button>
          </div>
        </div>

        {showHelp && <LabHelp />}

        <div className="grid grid-cols-2 gap-3 px-6 py-4 md:grid-cols-5">
          {stat("Published products needing lab data", summary?.applicable)}
          {stat("Missing THC / CBD", summary?.missing_thc, "thc")}
          {stat("Missing effects", summary?.missing_effects, "effects")}
          {stat("Missing terpenes", summary?.missing_terpenes, "terpenes")}
          {stat("Missing COA", summary?.missing_coa, "coa")}
        </div>
        {summary && (
          <p className="px-6 pb-3 text-xs text-ui-fg-subtle">
            The counts cover {data?.summary_status === "all" ? "all" : data?.summary_status} products. "Missing COA" means no certificate-backed
            data (a link alone, or numbers typed by hand or uploaded in bulk, do not count).
            {summary.ai_suggested_effects > 0 ? ` ${summary.ai_suggested_effects} have AI-suggested feelings, which are not counted as effects until staff confirm them.` : ""}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3 px-6 py-3">
          <div className="w-full sm:w-72">
            <Input
              type="search"
              size="small"
              placeholder="Search name, handle, SKU or legacy ID"
              aria-label="Search products"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="w-48">
            <Select
              size="small"
              value={category}
              onValueChange={(v) => {
                setCategory(v)
                setPage(0)
              }}
            >
              <Select.Trigger aria-label="Filter by category">
                <Select.Value placeholder="All categories" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value={ALL}>All categories</Select.Item>
                {data?.categories.map((c) => (
                  <Select.Item key={c.id} value={c.id}>
                    {c.name} ({c.count})
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
          <div className="w-52">
            <Select
              size="small"
              value={missing}
              onValueChange={(v) => {
                setMissing(v as MissingFilter | typeof ALL)
                setPage(0)
              }}
            >
              <Select.Trigger aria-label="Filter by missing data">
                <Select.Value placeholder="Any completeness" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value={ALL}>All products</Select.Item>
                {MISSING_OPTIONS.map((o) => (
                  <Select.Item key={o.value} value={o.value}>
                    {o.label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
          {(category !== ALL || missing !== ALL || query) && (
            <Button
              variant="transparent"
              size="small"
              onClick={() => {
                setSearch("")
                setQuery("")
                setCategory(ALL)
                setMissing(ALL)
                setPage(0)
              }}
            >
              Clear filters
            </Button>
          )}
        </div>

        {isError ? (
          <Text className="text-ui-fg-error px-6 py-8">
            {error instanceof Error ? error.message : "Could not load products."}
          </Text>
        ) : isLoading ? (
          <Text className="text-ui-fg-subtle px-6 py-8">Loading products...</Text>
        ) : data && data.products.length === 0 ? (
          <Text className="text-ui-fg-subtle px-6 py-8">No products match these filters.</Text>
        ) : (
          <div className={isFetching ? "opacity-70 transition-opacity" : undefined}>
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>Product</Table.HeaderCell>
                  <Table.HeaderCell>Category</Table.HeaderCell>
                  <Table.HeaderCell>Potency</Table.HeaderCell>
                  <Table.HeaderCell>Completeness</Table.HeaderCell>
                  <Table.HeaderCell>Last lab update</Table.HeaderCell>
                  <Table.HeaderCell className="w-12">
                    <span className="sr-only">Edit</span>
                  </Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {data?.products.map((product) => (
                  <Table.Row
                    key={product.product_id}
                    className="cursor-pointer"
                    onClick={() => setEditing(product)}
                  >
                    <Table.Cell>
                      <div className="flex items-center gap-x-3">
                        {product.thumbnail ? (
                          <img
                            src={product.thumbnail}
                            alt=""
                            loading="lazy"
                            className="h-8 w-8 shrink-0 rounded object-cover"
                          />
                        ) : (
                          <div className="bg-ui-bg-component h-8 w-8 shrink-0 rounded" />
                        )}
                        <div className="flex min-w-0 flex-col">
                          <Text size="small" weight="plus" className="max-w-[260px] truncate">
                            {product.title}
                          </Text>
                          <Text size="xsmall" className="text-ui-fg-muted max-w-[260px] truncate">
                            {product.handle} · {PHOTO_STATE_LABEL[product.photo_state]}
                          </Text>
                        </div>
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small">{product.categories.join(", ") || "-"}</Text>
                    </Table.Cell>
                    <Table.Cell>
                      <Text size="small" className={potencySummary(product) === "Not entered" ? "text-ui-fg-muted" : ""}>
                        {potencySummary(product)}
                      </Text>
                    </Table.Cell>
                    <Table.Cell>
                      <CompletenessBadges completeness={product.completeness} />
                    </Table.Cell>
                    <Table.Cell>
                      {product.lab_meta.lab_updated_at ? (
                        <div className="flex flex-col">
                          <Text size="small">{formatDateTime(product.lab_meta.lab_updated_at)}</Text>
                          <Text size="xsmall" className="text-ui-fg-muted">
                            {product.lab_meta.data_source ? SOURCE_LABEL[product.lab_meta.data_source] : ""}
                          </Text>
                        </div>
                      ) : (
                        <Text size="small" className="text-ui-fg-muted">
                          Never
                        </Text>
                      )}
                    </Table.Cell>
                    <Table.Cell>
                      <IconButton
                        size="small"
                        variant="transparent"
                        aria-label={`Edit lab data for ${product.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setEditing(product)
                        }}
                      >
                        <PencilSquare />
                      </IconButton>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
            <Table.Pagination
              count={data?.count ?? 0}
              pageSize={PAGE_SIZE}
              pageIndex={page}
              pageCount={pageCount}
              canPreviousPage={page > 0}
              canNextPage={page < pageCount - 1}
              previousPage={() => setPage((p) => Math.max(0, p - 1))}
              nextPage={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            />
          </div>
        )}
      </Container>

      <ImportHistory />

      <LabEditDrawer
        product={editing}
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null)
        }}
      />
      <UploadModal open={uploadOpen} onOpenChange={setUploadOpen} />
      <CoaBulkModal open={coaOpen} onOpenChange={setCoaOpen} />
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Lab data",
  icon: Beaker,
  nested: "/products",
  rank: 1,
})

export default LabDataPage
