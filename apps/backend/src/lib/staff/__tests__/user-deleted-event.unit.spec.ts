import { composedAccessSnapshot } from "./access-snapshot-fixture"
import staffUserDeleted from "../../../subscribers/staff-user-deleted"
import { ROLE_LOCK_KEY } from "../owners"

function fixture(live: boolean) {
  let exists = live
  let role: string | null = "owner"
  let queue = Promise.resolve()
  const locking = { execute: (_key: string, action: () => Promise<unknown>) => {
    const run = queue.then(action)
    queue = run.then(() => undefined, () => undefined)
    return run
  } }
  const container = {
    resolve: (key: string) => {
      if (key === "user") return { listUsers: async () => exists ? [{ id: "user_a" }] : [] }
      if (key === "staff") return {
        pendingStaffAccount: async () => null, staffAccessSnapshot: (id: string) => composedAccessSnapshot((k) => container.resolve(k))(id), listStaffRoleAssignments: async () => role ? [{ id: "assignment_a", user_id: "user_a", role }] : [],
        deleteStaffRoleAssignments: async () => { role = null },
      }
      if (key === "locking") return locking
      if (key === "logger") return { warn: () => undefined }
      throw new Error(`Unexpected service ${key}`)
    },
  }
  const event = () => staffUserDeleted({ event: { data: { id: "user_a" } }, container } as never)
  return { container, locking, event, setLive: (value: boolean) => { exists = value }, role: () => role }
}

it("keeps a live owner's role when an old deletion event arrives after compensation restored it", async () => {
  const f = fixture(true)
  await f.event()
  expect(f.role()).toBe("owner")
})

it("waits for deletion compensation before deciding whether to remove a role", async () => {
  const f = fixture(true)
  let resume!: () => void
  let entered!: () => void
  const started = new Promise<void>((resolve) => { entered = resolve })
  const released = new Promise<void>((resolve) => { resume = resolve })
  const rollback = f.locking.execute(ROLE_LOCK_KEY, async () => {
    f.setLive(false)
    entered()
    await released
    f.setLive(true)
  })
  await started
  const cleanup = f.event()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const roleDuringDeletion = f.role()
  resume()
  await Promise.all([rollback, cleanup])
  expect(roleDuringDeletion).toBe("owner")
  expect(f.role()).toBe("owner")
})

it("removes a truly deleted user's orphan assignment", async () => {
  const f = fixture(false)
  await f.event()
  expect(f.role()).toBeNull()
})
