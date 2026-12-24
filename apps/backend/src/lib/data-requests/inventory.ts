// Every subject-linked table has a selector and an explicit deletion treatment. List APIs are paginated by
// the engine. Empty parent ids never become an unfiltered query. Module names are the registered container keys.
export type Source = {
  section: string
  module: string
  entity: string
  parent: string
  parentField?: string
  field: string
  relations?: string[]
  action: "erase" | "anonymise" | "retain"
}
export const SOURCES: Source[] = [
  { section: "delivery_holds", module: "delivery", entity: "DeliveryHolds", parent: "carts", field: "cart_id", action: "retain" },
  { section: "delivery_holds", module: "delivery", entity: "DeliveryHolds", parent: "orders", field: "order_id", action: "retain" },
  { section: "delivery_payments", module: "delivery", entity: "DeliveryPayments", parent: "carts", field: "cart_id", action: "retain" },
  { section: "delivery_payments", module: "delivery", entity: "DeliveryPayments", parent: "delivery_holds", parentField: "cart_id", field: "cart_id", action: "retain" },
  { section: "delivery_notices", module: "delivery", entity: "DeliveryNotices", parent: "orders", field: "order_id", action: "retain" },
  { section: "customer_addresses", module: "customer", entity: "CustomerAddresses", parent: "customer", field: "customer_id", action: "erase" },
  { section: "customer_group_memberships", module: "customer", entity: "CustomerGroupCustomers", parent: "customer", field: "customer_id", action: "erase" },
  { section: "pricing_rules", module: "pricing", entity: "PriceRules", parent: "customer", field: "value", action: "retain" },
  { section: "pricing_list_rules", module: "pricing", entity: "PriceListRules", parent: "customer", field: "value", action: "retain" },
  { section: "pricing_preferences", module: "pricing", entity: "PricePreferences", parent: "customer", field: "value", action: "retain" },
  { section: "promotion_usage", module: "promotion", entity: "CampaignBudgetUsages", parent: "customer", field: "attribute_value", action: "retain" },
  { section: "promotion_targets", module: "promotion", entity: "PromotionRuleValues", parent: "customer", field: "value", action: "retain" },
  { section: "orders", module: "order", entity: "Orders", parent: "customer", field: "customer_id", relations: ["items", "items.tax_lines", "items.adjustments", "shipping_methods", "shipping_methods.tax_lines", "shipping_methods.adjustments", "shipping_address", "billing_address"], action: "anonymise" },
  { section: "carts", module: "cart", entity: "Carts", parent: "customer", field: "customer_id", relations: ["items", "items.tax_lines", "items.adjustments", "shipping_methods", "shipping_methods.tax_lines", "shipping_methods.adjustments", "shipping_address", "billing_address"], action: "anonymise" },
  { section: "cart_credit_lines", module: "cart", entity: "CreditLines", parent: "carts", field: "cart_id", action: "anonymise" },
  { section: "order_summaries", module: "order", entity: "OrderSummaries", parent: "orders", field: "order_id", action: "retain" },
  { section: "inventory_reservations", module: "inventory", entity: "ReservationItems", parent: "order_line_links", field: "line_item_id", action: "retain" },
  { section: "loyalty_accounts", module: "loyalty", entity: "LoyaltyAccounts", parent: "customer", field: "customer_id", action: "anonymise" },
  { section: "loyalty_ledger", module: "loyalty", entity: "LoyaltyLedgerEntries", parent: "loyalty_accounts", field: "account_id", action: "retain" },
  { section: "loyalty_earnings", module: "loyalty", entity: "LoyaltyEarnings", parent: "customer", field: "customer_id", action: "anonymise" },
  { section: "loyalty_holds", module: "loyalty", entity: "LoyaltyHolds", parent: "customer", field: "customer_id", action: "anonymise" },
  { section: "affiliates", module: "affiliate", entity: "Affiliates", parent: "customer", field: "customer_id", action: "anonymise" },
  { section: "affiliate_codes", module: "affiliate", entity: "AffiliateCodes", parent: "affiliates", field: "affiliate_id", action: "anonymise" },
  { section: "affiliate_referrals", module: "affiliate", entity: "AffiliateReferrals", parent: "affiliates", field: "affiliate_id", action: "anonymise" },
  { section: "affiliate_referrals", module: "affiliate", entity: "AffiliateReferrals", parent: "orders", field: "order_id", action: "anonymise" },
  { section: "affiliate_referrals", module: "affiliate", entity: "AffiliateReferrals", parent: "carts", field: "cart_id", action: "anonymise" },
  { section: "affiliate_payouts", module: "affiliate", entity: "AffiliatePayouts", parent: "affiliates", field: "affiliate_id", action: "anonymise" },
  { section: "affiliate_payouts", module: "affiliate", entity: "AffiliatePayouts", parent: "affiliate_referrals", parentField: "payout_id", field: "id", action: "anonymise" },
  { section: "affiliate_ledger", module: "affiliate", entity: "AffiliateLedgerEntries", parent: "affiliates", field: "affiliate_id", action: "retain" },
  { section: "affiliate_ledger", module: "affiliate", entity: "AffiliateLedgerEntries", parent: "affiliate_referrals", field: "referral_id", action: "retain" },
  { section: "affiliate_attributions", module: "affiliate", entity: "AffiliateCartAttributions", parent: "affiliate_codes", field: "code_id", action: "erase" },
  { section: "affiliate_attributions", module: "affiliate", entity: "AffiliateCartAttributions", parent: "carts", field: "cart_id", action: "erase" },
  { section: "reviews", module: "review", entity: "Reviews", parent: "customer", field: "customer_id", action: "erase" },
  { section: "review_reports", module: "review", entity: "ReviewReports", parent: "reviews", field: "review_id", action: "erase" },
  { section: "testimonials", module: "review", entity: "Testimonials", parent: "reviews", field: "source_review_id", action: "erase" },
  { section: "email_preferences", module: "emailLifecycle", entity: "EmailPreferences", parent: "customer", field: "customer_id", action: "erase" },
  { section: "abandoned_carts", module: "emailLifecycle", entity: "AbandonedCarts", parent: "customer", field: "customer_id", action: "erase" },
  { section: "stock_alerts", module: "emailLifecycle", entity: "StockAlerts", parent: "customer", field: "customer_id", action: "erase" },
  { section: "visitors", module: "visitorTracking", entity: "Visitors", parent: "customer", field: "customer_id", action: "erase" },
  { section: "visitor_events", module: "visitorTracking", entity: "VisitorEvents", parent: "visitors", field: "visitor_id", action: "erase" },
  { section: "visitor_events", module: "visitorTracking", entity: "VisitorEvents", parent: "orders", field: "order_id", action: "erase" },
  { section: "order_changes", module: "order", entity: "OrderChanges", parent: "orders", field: "order_id", action: "anonymise" },
  { section: "order_item_versions", module: "order", entity: "OrderItems", parent: "orders", field: "order_id", relations: ["item", "item.tax_lines", "item.adjustments"], action: "anonymise" },
  { section: "order_shipping_versions", module: "order", entity: "OrderShippings", parent: "orders", field: "order_id", relations: ["shipping_method", "shipping_method.tax_lines", "shipping_method.adjustments"], action: "anonymise" },
  { section: "order_transactions", module: "order", entity: "OrderTransactions", parent: "orders", field: "order_id", action: "retain" },
  { section: "order_credit_lines", module: "order", entity: "OrderCreditLines", parent: "orders", field: "order_id", action: "anonymise" },
  { section: "order_change_actions", module: "order", entity: "OrderChangeActions", parent: "orders", field: "order_id", action: "retain" },
  { section: "returns", module: "order", entity: "Returns", parent: "orders", field: "order_id", relations: ["items"], action: "anonymise" },
  { section: "claims", module: "order", entity: "OrderClaims", parent: "orders", field: "order_id", relations: ["claim_items", "claim_items.images", "additional_items", "additional_items.images"], action: "anonymise" },
  { section: "exchanges", module: "order", entity: "OrderExchanges", parent: "orders", field: "order_id", relations: ["additional_items"], action: "anonymise" },
  { section: "inventory_movements", module: "inventoryLedger", entity: "InventoryMovements", parent: "orders", field: "order_id", action: "retain" },
  { section: "payment_collections", module: "payment", entity: "PaymentCollections", parent: "collection_links", field: "id", action: "anonymise" },
  { section: "payments", module: "payment", entity: "Payments", parent: "payment_collections", field: "payment_collection_id", relations: ["captures", "refunds"], action: "retain" },
  { section: "payment_sessions", module: "payment", entity: "PaymentSessions", parent: "payment_collections", field: "payment_collection_id", action: "retain" },
  { section: "cashapp_payments", module: "cashAppLedger", entity: "CashAppPayments", parent: "payment_collections", field: "payment_collection_id", action: "anonymise" },
  { section: "cashapp_events", module: "cashAppLedger", entity: "CashAppPaymentEvents", parent: "cashapp_payments", field: "cashapp_payment_id", action: "retain" },
  { section: "crypto_states", module: "cryptoLedger", entity: "CryptoSessionStates", parent: "carts", field: "cart_id", action: "retain" },
  { section: "crypto_slots", module: "cryptoLedger", entity: "CryptoQuoteSlots", parent: "payment_collections", field: "payment_collection_id", action: "retain" },
  { section: "crypto_transactions", module: "cryptoLedger", entity: "CryptoUsedTxes", parent: "payment_sessions", field: "payment_session_id", action: "retain" },
  { section: "fulfillments", module: "fulfillment", entity: "Fulfillments", parent: "fulfillment_links", field: "id", relations: ["delivery_address", "items", "labels"], action: "anonymise" },
  { section: "auth_identities", module: "auth", entity: "AuthIdentities", parent: "customer", field: "app_metadata", relations: ["provider_identities", "verifications", "mfa_factors", "mfa_recovery_codes", "password_reset_tokens"], action: "erase" },
  { section: "staff_notes", module: "staff", entity: "StaffNotes", parent: "staff_targets", field: "target_id", action: "erase" },
  { section: "staff_flags", module: "staff", entity: "StaffFlags", parent: "staff_targets", field: "target_id", action: "erase" },
]

// The same selectors drive ingestion checks so adding an inventory relationship cannot omit its guard.
export const RECORD_LINK_FIELDS = [...new Set(["id", ...SOURCES.flatMap((source) => [source.field, ...(source.parentField ? [source.parentField] : [])]).filter((field) => field !== "app_metadata"), "code_id", "payout_id", "payment_session_id", "payment_id", "restored_cart_id", "recovered_order_id", "reporter_key"])]


// Recovery relationships are selectors for deletion, never independent proof of buyer ownership.
// Each exported link and its dependent purchase fields must be authorised by the parent inventory.
export const RECOVERY_EXPORT_LINKS = [
  { field: "cart_id", parent: "carts", dependent: [] },
  { field: "restored_cart_id", parent: "carts", dependent: [] },
  { field: "recovered_order_id", parent: "orders", dependent: ["recovered_value_cents", "recovered_at", "status"] },
]
