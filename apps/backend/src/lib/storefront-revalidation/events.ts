import {
  InventoryEvents,
  InventoryLevelWorkflowEvents,
  PricingEvents,
  ProductCategoryWorkflowEvents,
  ProductEvents,
  ProductVariantWorkflowEvents,
  ProductWorkflowEvents,
  ReservationItemWorkflowEvents,
} from "@medusajs/framework/utils"

import { DEAL_CHANGED_EVENT } from "../deals/revalidate"

const mutations = ["CREATED", "UPDATED", "DELETED", "RESTORED", "ATTACHED", "DETACHED"]
const moduleEvents = (events: Record<string, string>, prefixes: string[]) => Object.entries(events)
  .filter(([key]) => prefixes.some((prefix) => mutations.some((mutation) => key === `${prefix}_${mutation}`)))
  .map(([, name]) => name)

// Link-service events, also emitted by the admin channel-management workflows.
export const salesChannelMembershipEvents = ["LinkProductSalesChannel", "LinkSalesChannelStockLocation"]
  .flatMap((entity) => ["attached", "detached"].map((action) => `${entity}.${action}`))

export const catalogChangeEvents = Array.from(new Set([
  ...salesChannelMembershipEvents,
  // A deal saved or switched live/draft in the admin (emitted by the route): the `deals` tag and the static Deals page.
  DEAL_CHANGED_EVENT,
  ...Object.values(ProductWorkflowEvents),
  ...Object.values(ProductVariantWorkflowEvents),
  ...Object.values(ProductCategoryWorkflowEvents),
  ...Object.values(InventoryLevelWorkflowEvents),
  ...Object.values(ReservationItemWorkflowEvents),
  ...moduleEvents(ProductEvents, ["PRODUCT", "PRODUCT_VARIANT", "PRODUCT_CATEGORY"]),
  ...moduleEvents(PricingEvents, ["PRICE", "PRICE_LIST", "PRICE_SET", "PRICE_RULE", "PRICE_LIST_RULE"]),
  ...moduleEvents(InventoryEvents, ["INVENTORY_LEVEL", "RESERVATION_ITEM", "INVENTORY_ITEM"]),
  ...["created", "updated", "deleted", "restored"].map((action) => `strain.strain-profile.${action}`),
  // MedusaService emits these module events; no public PromotionEvents enum.
  ...["promotion", "promotion-rule", "promotion-rule-value", "application-method", "campaign"].flatMap((entity) => ["created", "updated", "deleted"].map((action) => `promotion.${entity}.${action}`)),
]))
