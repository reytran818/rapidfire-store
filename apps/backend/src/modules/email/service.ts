import type {
  Logger,
  ProviderSendNotificationDTO,
  ProviderSendNotificationResultsDTO,
} from "@medusajs/framework/types"
import { AbstractNotificationProviderService, MedusaError } from "@medusajs/framework/utils"

// Notification provider for Resend (https://resend.com/docs/api-reference/emails/send-email).
// Plain fetch against POST https://api.resend.com/emails, no SDK. Registered by
// medusa-config.ts when EMAIL_PROVIDER=resend.
//
// - Sends the rendered subject / html / text carried in `content` (the templates in
//   ./templates are rendered by the subscribers, not by Resend).
// - Sends the notification's idempotency key as Resend's `Idempotency-Key` header, so a
//   retried request (ours, below, or the caller's) can never produce a second email
//   within Resend's 24 hour window.
// - Retries 429 and 5xx twice with the same key; everything else fails at once.
// - Never logs the recipient, the body or the API key.

export type ResendOptions = {
  api_key: string
  from: string
  reply_to?: string
  /** Override for tests. */
  api_url?: string
  timeout_ms?: number
  retry_delay_ms?: number
}

export const RESEND_API_URL = "https://api.resend.com/emails"
const MAX_ATTEMPTS = 3

type NotificationWithKey = ProviderSendNotificationDTO & {
  idempotency_key?: string | null
  id?: string
}

const ALLOWED_HEADERS = new Set(["list-unsubscribe", "list-unsubscribe-post"])

/** Only the two unsubscribe headers are ever forwarded, and only as single-line strings. */
export function safeHeaders(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object") {
    return null
  }
  const out: Record<string, string> = {}
  for (const [key, header] of Object.entries(value as Record<string, unknown>)) {
    if (ALLOWED_HEADERS.has(key.toLowerCase()) && typeof header === "string" && !/[\r\n]/.test(header)) {
      out[key] = header.slice(0, 1000)
    }
  }
  return Object.keys(out).length ? out : null
}

export class ResendNotificationProviderService extends AbstractNotificationProviderService {
  static identifier = "notification-resend"

  protected readonly options_: ResendOptions
  protected readonly logger_: Pick<Logger, "info" | "warn" | "error"> | undefined

  static validateOptions(options: Record<string, unknown>) {
    if (!options?.api_key || typeof options.api_key !== "string") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Resend provider: api_key is required (RESEND_API_KEY)")
    }
    if (!options?.from || typeof options.from !== "string") {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "Resend provider: from is required (EMAIL_FROM)")
    }
  }

  constructor({ logger }: { logger?: Logger }, options: ResendOptions) {
    super()
    this.options_ = options
    this.logger_ = logger
  }

  async send(notification: ProviderSendNotificationDTO): Promise<ProviderSendNotificationResultsDTO> {
    if (!notification) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "No notification information provided")
    }
    const n = notification as NotificationWithKey
    const subject = n.content?.subject
    const html = n.content?.html
    const text = n.content?.text
    if (!n.to || !subject || (!html && !text)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `Resend provider needs a recipient and rendered content (template "${n.template}")`
      )
    }

    const extraHeaders = safeHeaders((n.content as { headers?: unknown } | null | undefined)?.headers)
    const body: Record<string, unknown> = {
      from: n.from?.trim() || this.options_.from,
      to: [n.to],
      subject,
      ...(html ? { html } : {}),
      ...(text ? { text } : {}),
      ...(this.options_.reply_to ? { reply_to: this.options_.reply_to } : {}),
      // Marketing mail: RFC 8058 List-Unsubscribe / List-Unsubscribe-Post (Resend `headers`).
      ...(extraHeaders ? { headers: extraHeaders } : {}),
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options_.api_key}`,
      "Content-Type": "application/json",
    }
    const key = n.idempotency_key || n.id
    if (key) {
      headers["Idempotency-Key"] = key.slice(0, 256)
    }

    const url = this.options_.api_url ?? RESEND_API_URL
    const delay = this.options_.retry_delay_ms ?? 400
    let lastError = "unknown error"

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let status = 0
      try {
        const response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.options_.timeout_ms ?? 10_000),
        })
        status = response.status
        const payload = (await response.json().catch(() => ({}))) as {
          id?: string
          name?: string
          message?: string
        }
        if (response.ok) {
          return { id: payload.id }
        }
        lastError = `${status} ${payload.name ?? "error"}: ${payload.message ?? "no message"}`
      } catch (error) {
        lastError = `request failed: ${(error as Error).name === "TimeoutError" ? "timeout" : (error as Error).message}`
        status = 0
      }

      const retryable = status === 0 || status === 429 || status >= 500
      if (!retryable || attempt === MAX_ATTEMPTS) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, delay * attempt))
    }

    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      `Failed to send email through Resend (template "${n.template}"): ${lastError}`
    )
  }
}
