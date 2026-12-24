import { container } from "@medusajs/framework"
import warmSearch from "../../loaders/warm-search"
import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { InjectManager, InjectTransactionManager, MedusaContext, MedusaService } from "@medusajs/framework/utils"
import type { Snapshot } from "../../lib/recommendations/types"
import RecommendationSnapshot from "./models/recommendation-snapshot"

class RecommendationsModuleService extends MedusaService({ RecommendationSnapshot }) {
  // Application loaders are not discovered from src/loaders in Medusa v2.
  // Run the loader after all modules and the query service are registered.
  get __hooks() {
    return {
      onApplicationStart: () => warmSearch(container),
    }
  }

  @InjectManager()
  async writeSnapshot(
    snapshot: Snapshot,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<void> {
    await this.writeSnapshot_(snapshot, sharedContext)
  }

  // Medusa's default JSON updates merge keys and arrays. Publish a complete replacement,
  // atomically, so removed products and pairings cannot survive the next build.
  @InjectTransactionManager()
  protected async writeSnapshot_(
    snapshot: Snapshot,
    @MedusaContext() sharedContext: Context<SqlEntityManager> = {}
  ): Promise<void> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    await manager.execute(
      `INSERT INTO recommendation_snapshot (id, built_at, payload) VALUES (?, ?, ?::jsonb)
       ON CONFLICT (id) DO UPDATE SET built_at = EXCLUDED.built_at, payload = EXCLUDED.payload,
         updated_at = now(), deleted_at = NULL`,
      ["current", snapshot.built_at, JSON.stringify(snapshot)]
    )
  }
}

export default RecommendationsModuleService
