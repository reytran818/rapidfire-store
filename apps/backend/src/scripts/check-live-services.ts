/**
 * Real-service check: for every outside service the store is configured to use, says OK, not configured,
 * failing (with a plain reason) or skipped. Run it on a server, or on a staging copy, after the env is set:
 *
 *   npx medusa exec ./src/scripts/check-live-services.ts
 *   npx medusa exec ./src/scripts/check-live-services.ts -- --send     (also sends ONE email, see below)
 *   npx medusa exec ./src/scripts/check-live-services.ts -- --write    (also writes ONE tiny private object, see below)
 *
 * By default it only reads settings and makes read-only requests: nothing is written to file storage and no
 * email is sent. The two flags are independent.
 *
 * What it does, by service:
 *   email provider   checks the provider settings; with --send, sends one message, only to the first full address on
 *                    EMAIL_DEV_ALLOWLIST (nothing is sent without --send)
 *   file storage     checks the settings; with --write, stores one tiny private test object, reads it back and
 *                    deletes it (on a server this is a real write to the bucket; a failed delete is reported with its id)
 *   redis            PING
 *   crypto explorers looks up one well-known public mainnet transaction (read-only GET requests)
 *   octoswitch       reports whether a key is set; the plugin has no health call, so nothing is contacted
 *   cash app         checks the cashtag is set and valid (nothing to contact: staff confirm payments by hand)
 *
 * It never moves money and never prints a secret value. The exit status is 1 when anything is failing.
 * The logic and its tests live in src/lib/live-services; this file only connects the real clients.
 */
import type { ExecArgs } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import Redis from "ioredis"
import { sendEmail } from "../lib/email/send"
import { formatReport, hasFailure, runLiveServiceChecks, type FileStore } from "../lib/live-services/check"

type FileService = {
  createFiles(data: { filename: string; mimeType: string; content: string; access: "public" | "private" }): Promise<{ id: string; url: string }>
  getAsBuffer(id: string): Promise<Buffer>
  deleteFiles(id: string): Promise<void>
}

export default async function checkLiveServices({ container, args }: ExecArgs) {
  const argv = [...(args ?? []), ...process.argv.slice(2)]
  const send = argv.includes("--send")
  const write = argv.includes("--write")

  const fileStore: FileStore = {
    async put(name, content) {
      const files = container.resolve(Modules.FILE) as unknown as FileService
      const saved = await files.createFiles({
        filename: name,
        mimeType: "text/plain",
        content: Buffer.from(content, "utf8").toString("base64"),
        // Private: the test object is never published, even for the moment it exists.
        access: "private",
      })
      return { id: saved.id, url: saved.url }
    },
    async get(id) {
      const files = container.resolve(Modules.FILE) as unknown as FileService
      const buffer = await files.getAsBuffer(id).catch(() => null)
      return buffer ? buffer.toString("utf8") : null
    },
    async remove(id) {
      const files = container.resolve(Modules.FILE) as unknown as FileService
      await files.deleteFiles(id)
    },
  }

  const reports = await runLiveServiceChecks({
    env: process.env,
    send,
    write,
    fetchFn: fetch,
    fileStore,
    redisPing: async (url) => {
      const client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 5000, retryStrategy: () => null })
      // An unreachable server must end this check, not crash the process with an unhandled error event.
      client.on("error", () => undefined)
      try {
        await client.connect()
        return await client.ping()
      } finally {
        client.disconnect()
      }
    },
    sendTestEmail: async (to) => {
      const subject = "Rapid Fire live service check"
      const text = "This is a one-off test message from the live service check. No action is needed."
      const result = await sendEmail(container, {
        to,
        template: "live-service-check",
        rendered: { subject, preheader: "Live service check", text, html: `<p>${text}</p>` },
        idempotencyKey: `live-service-check:${Date.now()}`,
        trigger: "live-service-check",
      })
      return result
    },
  })

  console.log(formatReport(reports))
  if (hasFailure(reports)) process.exitCode = 1
}
