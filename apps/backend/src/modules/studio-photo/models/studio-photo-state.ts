import { model } from "@medusajs/framework/utils"

// Deliberately unlinked: no graph relation, store route or product metadata exposes this ledger.
const StudioPhotoState = model.define("studio_photo_state", {
  id: model.id({ prefix: "photo" }).primaryKey(),
  product_id: model.text(),
  data: model.json(),
}).indexes([{ on: ["product_id"], unique: true }])

export default StudioPhotoState
