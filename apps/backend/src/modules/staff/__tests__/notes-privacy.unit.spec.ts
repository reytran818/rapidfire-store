import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { cleanNoteBody, flagAllowed, isTesterOrder, NOTE_MAX_CHARS } from "../../../lib/staff/notes"

function sources(dir: string, exts = /\.(ts|tsx|js|mjs)$/): string[] {
  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  return entries.flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === "__tests__" || name === "node_modules" || name === ".next" ? [] : sources(path, exts)
    return exts.test(name) ? [path] : []
  })
}

// Staff-module identifiers only. A bare "staff_note" would also match another lane's own column of that name (reviews).
const READABLE_METADATA_WRITE = /(?:\bmetadata|["']metadata["'])\s*[:=]|updateOrders|updateCustomers|setMetadata/

const STAFF_ONLY = /modules\/staff|lib\/staff|StaffNote|StaffFlag|listStaffNotes|listStaffFlags|createStaffNotes|createStaffFlags|\bstaff_flag\b|STAFF_MODULE|staffService/

describe("staff notes and flags never reach customers", () => {
  it("distinguishes an auth-identity lookup filter from customer-readable metadata writes", () => {
    expect(READABLE_METADATA_WRITE.test("{ app_metadata: { user_id: id } }")).toBe(false)
    expect(READABLE_METADATA_WRITE.test("user.metadata?.status")).toBe(false)
  })

  it.each(["metadata: { note: body }", "\"metadata\": { note: body }", "metadata = note", "updateOrders", "updateCustomers", "setMetadata"])("still refuses the customer-readable write %s", (code) => {
    expect(READABLE_METADATA_WRITE.test(code)).toBe(true)
  })

  const backend = join(__dirname, "..", "..", "..")

  it("no store API route, email builder or storefront file touches the staff notes or flags", () => {
    const places = [
      join(backend, "api", "store"),
      join(backend, "lib", "email"),
      join(backend, "modules", "email"),
      join(backend, "..", "..", "storefront", "src"),
    ]
    const offenders = places.flatMap((dir) => sources(dir)).filter((file) => STAFF_ONLY.test(readFileSync(file, "utf8")))
    expect(offenders).toEqual([])
  })

  it("the staff module has no module link, so no store query can join it onto an order or customer", () => {
    const links = sources(join(backend, "links")).filter((file) => /modules\/staff|STAFF_MODULE|staff_/.test(readFileSync(file, "utf8")))
    expect(links).toEqual([])
  })

  it("staff note and flag code never writes to metadata (customer-readable)", () => {
    const files = [
      ...sources(join(backend, "lib", "staff")),
      ...sources(join(backend, "api", "admin", "staff")),
      ...sources(join(backend, "modules", "staff")),
      // invites.ts writes the intended staff role into an admin INVITE's metadata (staff-only: invites are read through
      // staff.invite / settings.edit routes, never the store API); it holds no note, flag or customer data.
      // owners.ts passes a staff member's own ADMIN USER metadata edit through (POST /admin/users/:id) after protecting
      // reserved staff_ keys; admin users are never read through the store API and it adds no note, flag or customer data.
      // Invite acceptance state is in the staff module's own table, never in metadata.
    ].filter((f) => !f.endsWith("audit-summary.ts") && !/lib[\\/]staff[\\/](invites|owners)\.ts$/.test(f))
    const code = (file: string) =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
        .join("\n")
    const offenders = files.filter((file) => READABLE_METADATA_WRITE.test(code(file)))
    expect(offenders).toEqual([])
  })

  it("the note model has no customer-facing fields and the tables are the module's own", () => {
    const model = readFileSync(join(backend, "modules", "staff", "models", "staff-note.ts"), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n")
    expect(model).not.toMatch(/metadata|customer_visible|public/)
  })
})

describe("note and flag rules", () => {
  it("cleans a note and refuses empty or too long ones", () => {
    expect(cleanNoteBody("  hello\r\nworld \u0007 ")).toBe("hello\nworld")
    expect(() => cleanNoteBody("   ")).toThrow()
    expect(() => cleanNoteBody("x".repeat(NOTE_MAX_CHARS + 1))).toThrow()
    expect(cleanNoteBody("x".repeat(NOTE_MAX_CHARS))).toHaveLength(NOTE_MAX_CHARS)
  })

  it("flags apply to the right kind of record", () => {
    expect(flagAllowed("customer", "wholesale")).toBe(true)
    expect(flagAllowed("customer", "rep_follow_up")).toBe(false)
    expect(flagAllowed("order", "rep_follow_up")).toBe(true)
    expect(flagAllowed("order", "wholesale")).toBe(false)
    expect(flagAllowed("order", "tester")).toBe(true)
  })

  it("testers are recognised by flagged order or flagged customer", () => {
    const filter = { customerIds: new Set(["cus_t"]), orderIds: new Set(["order_t"]) }
    expect(isTesterOrder({ id: "order_t" }, filter)).toBe(true)
    expect(isTesterOrder({ id: "order_x", customer_id: "cus_t" }, filter)).toBe(true)
    expect(isTesterOrder({ id: "order_x", customer_id: "cus_real" }, filter)).toBe(false)
    expect(isTesterOrder({ id: "order_x", customer_id: null }, filter)).toBe(false)
  })
})
