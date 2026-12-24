import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { InjectManager, InjectTransactionManager, MedusaContext, MedusaService } from "@medusajs/framework/utils"
import { samePhotoSnapshot, readPhotoState, type PhotoProduct, type PhotoState, type PhotoUpdate } from "../../scripts/apply-studio-photos-rules"
import StudioPhotoState from "./models/studio-photo-state"

class StudioPhotoModuleService extends MedusaService({ StudioPhotoState }) {
  @InjectManager()
  async listCatalog(
    config: { skip: number; take: number },
    @MedusaContext() context: Context<SqlEntityManager> = {},
  ): Promise<PhotoProduct[]> {
    const manager = context.manager as SqlEntityManager
    // MVCC revisions detect ABA edits even if staff updates reuse a millisecond timestamp.
    // Core DTOs omit both xmin and image updated_at, so read them inside this module.
    const products: PhotoProduct[] = await manager.execute(
      "select id, handle, thumbnail, metadata, updated_at, xmin::text as revision from product where deleted_at is null order by id limit ? offset ?",
      [config.take, config.skip],
    )
    for (const product of products) product.images = await this.images_(manager, product.id)
    return products
  }

  protected async images_(manager: SqlEntityManager, id: string): Promise<PhotoProduct["images"]> {
    return await manager.execute(
      "select id, url, metadata, rank, updated_at, xmin::text as revision from image where product_id = ? and deleted_at is null order by rank, id",
      [id],
    )
  }

  @InjectManager()
  async getState(
    product: PhotoProduct,
    @MedusaContext() context: Context<SqlEntityManager> = {},
  ): Promise<PhotoState | null> {
    const [row] = await this.listStudioPhotoStates({ product_id: product.id }, { take: 1 }, context)
    return readPhotoState({ ...product, photoState: row?.data as PhotoState ?? null })
  }

  @InjectManager()
  async compareAndSet(
    snapshot: PhotoProduct,
    update: PhotoUpdate,
    @MedusaContext() context: Context<SqlEntityManager> = {},
  ): Promise<boolean> {
    return await this.compareAndSet_(snapshot, update, context)
  }

  @InjectTransactionManager()
  protected async compareAndSet_(
    snapshot: PhotoProduct,
    update: PhotoUpdate,
    @MedusaContext() context: Context<SqlEntityManager> = {},
  ): Promise<boolean> {
    const manager = context.transactionManager as SqlEntityManager
    // FOR UPDATE also blocks image insertion through the product foreign key. Lock every
    // image, including deleted rows, to serialize URL, alt, rank and membership edits.
    const [current]: PhotoProduct[] = await manager.execute(
      "select id, handle, thumbnail, metadata, updated_at, xmin::text as revision from product where id = ? and deleted_at is null for update",
      [snapshot.id],
    )
    if (!current) return false
    await manager.execute("select id from image where product_id = ? order by id for update", [snapshot.id])
    current.images = await this.images_(manager, snapshot.id)
    current.photoState = await this.getState(current, context)
    if (!samePhotoSnapshot(snapshot, current)) return false
    // URL-only writes preserve image IDs, variant links, alt metadata and rank. JSON is
    // replaced, never deep-merged, and the private ledger commits in this same transaction.
    for (const image of update.images) {
      if (image.url !== current.images.find((i) => i.id === image.id)?.url) {
        await manager.execute("update image set url = ?, updated_at = clock_timestamp() where id = ? and product_id = ?", [image.url, image.id, snapshot.id])
      }
    }
    await manager.execute("update product set thumbnail = ?, metadata = ?::jsonb, updated_at = clock_timestamp() where id = ?", [update.thumbnail, JSON.stringify(update.metadata), snapshot.id])
    const [row] = await this.listStudioPhotoStates({ product_id: snapshot.id }, { take: 1 }, context)
    if (row) await this.deleteStudioPhotoStates([row.id], context)
    await this.createStudioPhotoStates({ product_id: snapshot.id, data: update.photoState }, context)
    return true
  }
}

export default StudioPhotoModuleService
