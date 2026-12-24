import type { AuthenticatedMedusaRequest } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import type { ZodType } from "@medusajs/framework/zod"
import { runForecast } from "../../../lib/forecasting/run"
import { forecastingService, latestRun, type RunRow, runItems } from "../../../lib/forecasting/store"
import type { ForecastItem } from "../../../lib/forecasting/types"

export function parseOrThrow<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value ?? {})
  if (!result.success) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      result.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ")
    )
  }
  return result.data
}

export function actorId(req: AuthenticatedMedusaRequest): string | null {
  return req.auth_context?.actor_id ?? null
}

let firstBuild: Promise<RunRow> | null = null

/**
 * The latest run and its items. With no run at all (fresh install, before the
 * first nightly job) one is built on the spot, once per process.
 */
export async function loadLatest(req: AuthenticatedMedusaRequest): Promise<{ run: RunRow; items: ForecastItem[] }> {
  const service = forecastingService(req.scope)
  let run = await latestRun(service)
  if (!run) {
    firstBuild ??= runForecast(req.scope, { trigger: "first-view", waitSeconds: 120 })
      .then((outcome) => outcome.run)
      .finally(() => {
        firstBuild = null
      })
    run = await firstBuild
  }
  return { run, items: await runItems(service, run) }
}

export function runView(run: RunRow) {
  return {
    id: run.id,
    built_at: new Date(run.built_at).toISOString(),
    trigger: run.trigger,
    item_count: run.item_count,
    duration_ms: run.duration_ms,
  }
}
