import { MODEL_COVERAGE } from "./model-coverage"
import { RECOVERY_EXPORT_LINKS, SOURCES } from "./inventory"

export type TableTreatment = {
  find: string
  disclose: string
  erase: string
  writers: string
  finance: string
  defer: string
}

const redaction = "Explicit allowlist only; exclude credentials, metadata, staff text and other people's fields"
const guarded = "Module mutations, internal callbacks, HTTP, jobs and imports check record/email/provider tombstones under the shared data lock"
const policy = "Export defaults OFF; deletion is locked OFF pending supported local-plugin handling and DR11 rewards policy; DR1-DR12 approval, fresh verification and signed preview required"
const financial = "Keep amounts, dates and financial foreign keys; typed rewards/referral reconciliation remains available without personal text"
const treatments: Record<string, TableTreatment> = {
  delivery_holds: { find: "Subject cart_id and order_id, including released/expired rows", disclose: "Owned ZIP, window, ETA and lease fields only; exclude staff attention text and flags", erase: "Retain and defer every matched delivery record under DR5; never release capacity through erasure", writers: guarded + "; mutate acquires the data boundary before reservation locks", finance: "Keep the recorded delivery promise and order association intact", defer: policy + "; delivery evidence requires an approved enforceable retention/archive policy" },
  delivery_payments: { find: "Subject cart_id, including cart ids on owned delivery holds", disclose: "Owned window, ZIP and enabled state only; exclude internal collection reference", erase: "Retain immutable pre-payment promise and defer under DR5", writers: guarded, finance: "Never rewrite the delivery promise to refuse money already authorized or captured", defer: policy + "; payment delivery evidence requires approved retention/archive handling" },
  delivery_notices: { find: "Subject order_id", disclose: "Owned notice kind, window, ETA and send date only; exclude internal source key", erase: "Retain delivery notice evidence and defer under DR5", writers: guarded + "; notice sender also uses sendEmail's erasure boundary", finance: "Keep the order delivery communication evidence intact", defer: policy + "; delivery communication evidence requires approved retention/archive handling" },
  customer: { find: "Unique customer id or exact case-folded profile email; linked provider subjects and email aliases require identity review", disclose: redaction, erase: "Anonymise profile, tombstone customer/import identifiers; keep opaque id for financial links", writers: guarded, finance: financial, defer: policy + "; open orders, deliveries, rewards, payments, after-sales and aliases block" },
  auth_identities: { find: "AuthIdentity.app_metadata.customer_id; include all linked providers, MFA, recovery, reset tokens and verification entities", disclose: "Provider identity and verification allowlists only; never credential hashes, tokens, MFA secrets, recovery codes or provider payloads", erase: "Delete identities and credential children; keep record and provider/subject digests before deletion", writers: guarded + "; provider create/update and MFA/reset/verification callbacks guarded too", finance: "No authentication access is retained for financial reconciliation", defer: policy + "; linked staff identity and any different emailpass entity_id or provider/verification email require review" },
  customer_addresses: { find: "Customer id, including soft-deleted saved addresses", disclose: redaction, erase: "Hard-delete saved addresses and tombstone their ids", writers: guarded, finance: "Order/delivery addresses are separate retained records, never inferred from a saved-address deletion", defer: policy },
  customer_group_memberships: { find: "Membership customer_id; shared group is identified through membership, never owned by the shopper", disclose: "Membership and group ids only; exclude membership metadata and other members", erase: "Delete subject membership and tombstone; retain shared group", writers: guarded + "; addCustomerToGroup guarded", finance: "Shared eligibility and other memberships remain intact", defer: policy },
  orders: { find: "customer_id; unattached guest order with exact verified profile email; never another account's order by email", disclose: redaction + "; money/status/items and owned addresses selected explicitly", erase: "Anonymise eligible email/customer/metadata fields; retain totals, dates, rows and financial links; tombstone root and declared children", writers: guarded + "; order-change and fulfillment callbacks guarded", finance: financial + "; no refund or payment execution is attempted by erasure", defer: policy + "; nonterminal status, delivery records, recorded refunds, unresolved staff flags, after-sales and unsupported references block" },
  carts: { find: "customer_id, exact verified unattached guest email, and subject order-cart links", disclose: redaction + "; owned items and addresses only", erase: "Anonymise personal fields and declared item/shipping metadata; retain amounts and recovery/financial links; tombstone", writers: guarded, finance: "Do not recreate a cart, payment session or redemption while erasing", defer: policy + "; completed-cart addresses and financial references block" },
  cart_credit_lines: { find: "Subject cart_id, including soft-deleted credit lines", disclose: "Id, cart id and amount only; no metadata or free-text reference", erase: "Clear metadata, retain amount and line, tombstone", writers: guarded, finance: "Cart credit amount and payment calculations remain unchanged", defer: policy + "; any reference or reference_id needs approved retention" },
  order_summaries: { find: "Subject order_id and every stored order version", disclose: "Ids and version only; totals remain in the order export, no arbitrary totals object", erase: "Retain immutable economic summary and opaque links; tombstone", writers: guarded, finance: "Keep version totals for order/refund reconciliation", defer: policy + "; parent order and after-sales gates apply" },
  inventory_reservations: { find: "Current subject order/cart line ids and historical order-item version line ids", disclose: "Ids, inventory/location/line ids and quantity only; no descriptions, metadata or staff identity", erase: "Retain reservation; any matched reservation blocks erasure rather than releasing stock", writers: guarded, finance: "Reserved stock must finish its owning order operation; erasure never changes quantities", defer: "Stock reservations require resolution and approved retention treatment, independently of parent order status" },
  loyalty_accounts: { find: "customer_id, then account children and custom customer-loyalty link", disclose: "Selected balance/tier fields only; no legacy_internal or arbitrary metadata", erase: "Anonymise account customer link and metadata; keep account, ledger and tombstones", writers: guarded + "; adjust/redemption/restoration have typed financial exceptions", finance: financial + "; balances, clawbacks and immutable movements must reconcile", defer: policy + "; active holds, pending earnings and unsupported immutable text block" },
  loyalty_ledger: { find: "Subject loyalty account_id", disclose: "Ids and financial deltas only; no reasons, metadata, legacy references or staff ids", erase: "Retain immutable ledger; block unsupported reasons, metadata or legacy_ref", writers: guarded + "; only fixed typed financial adjustments bypass erased-link rejection", finance: "Never change or delete an earning, debit, refund restoration or clawback movement", defer: policy + "; nonfinancial retained content needs counsel treatment" },
  loyalty_earnings: { find: "Subject customer_id and retained account/order links", disclose: "Allowlisted amounts, status and dates only; no other person's fields", erase: "Defer erasure of every earning record; keep customer links, earned money and financial evidence unchanged pending DR11", writers: guarded + "; typed financial updates remain allowed", finance: financial, defer: policy + "; every earning status blocks until the approved entitlement treatment is implemented" },
  loyalty_holds: { find: "Subject customer_id and retained account/cart/order links", disclose: "Allowlisted hold amount, status and owned record links only", erase: "Replace customer link with anonymous reference; retain hold and tombstones", writers: guarded + "; typed restoration remains allowed", finance: "Reserved/debited/restored credit must reconcile without reopening redemption", defer: policy + "; active holds block" },
  affiliates: { find: "customer_id or exact verified profile email application; conflicting account link requires review before child lookup", disclose: "Allowlisted applicant/profile fields; exclude payout_method, payout_details, notes and staff identity", erase: "Anonymise profile; pause account; clear payout/applicant free text; tombstone", writers: guarded + "; ordinary payout creation cannot use an erased payee", finance: "Settle pending/approved affiliate commissions BEFORE erasure; keep existing payout and immutable ledger ids", defer: policy + "; unsettled own liabilities block until payout or a constrained retained-payee path exists" },
  affiliate_codes: { find: "Subject affiliate_id", disclose: "Allowlisted subject code fields only; exclude other affiliates' codes", erase: "Deactivate and replace personal code; retain opaque id and tombstone", writers: guarded, finance: "Keep referral/code foreign keys for financial reconciliation", defer: policy + "; parent affiliate liabilities apply" },
  affiliate_referrals: { find: "Affiliate side by affiliate_id; referred-buyer side by owned order_id and cart_id", disclose: "Mask another buyer's order number; omit their order/cart ids; buyer export omits another affiliate/code/payout identity", erase: "Clear mutable reasons; anonymise own affiliate code_key; keep money and opaque financial links; tombstone", writers: guarded + "; only fixed financial/status fields may reconcile after buyer erasure", finance: financial + "; affiliate-side pending/approved liabilities must be settled before erasure", defer: policy + "; own affiliate liabilities and unsupported linked payout/ledger text block" },
  affiliate_payouts: { find: "Own affiliate_id or payout_id on buyer-side referrals", disclose: "Own payouts' amounts, currency, dates and counts only; no method, reference, note, staff id or another affiliate's payout", erase: "Retain financial payout; clear supported own reference/note; any retained method text blocks", writers: guarded + "; payout creation for erased affiliate remains refused", finance: "Keep payout/referral/ledger associations; do not erase an unsettled payee", defer: policy + "; ALL nonempty method text needs approved redaction; another affiliate's reference/note blocks too" },
  affiliate_ledger: { find: "Own affiliate_id and buyer-linked referral_id, including linked payouts", disclose: "Financial kind/amount/currency; omit staff text and unrelated affiliate/payout links", erase: "Retain immutable movements; tombstone inventoried ids; unsupported retained content blocks", writers: guarded + "; only fixed typed financial ledger inserts may reconcile", finance: "Commission, payout, refund and clawback movements remain reconcilable", defer: policy + "; unsupported immutable reason requires reviewed treatment" },
  affiliate_attributions: { find: "Own affiliate code_id or subject cart_id, both sides", disclose: "Only subject cart attribution; omit another affiliate's code identity", erase: "Delete matched attribution and tombstone; shared codes remain intact", writers: guarded, finance: "Booked referrals and payouts remain separate retained records", defer: policy },
  affiliate_click_days: { find: "Subject affiliate_id; counts by code/day have no individual visitor id", disclose: "Own affiliate's aggregate count/day only", erase: "Retain counts and opaque affiliate/code links; tombstone inventoried ids", writers: guarded, finance: "No individual buyer or payment value is inferred from counts", defer: policy },
  reviews: { find: "Subject customer_id; linked source review identifies testimonials", disclose: "Original shopper text and allowed review fields; staff-moderated text and internal screening/notes excluded", erase: "Delete own reviews, related reports and source-linked testimonials; tombstone", writers: guarded, finance: "Retain parent order financial record separately", defer: policy + "; manually copied or unattributed content needs separate reviewed response" },
  review_reports: { find: "Reports on own reviews PLUS both verified/customer reporterKeys(customer_id) on other reviews", disclose: "Only requester's reports; omit reporter keys, other reporters and staff-only data", erase: "Delete own reports and reports on erased reviews; retain unrelated reviews; tombstone reporter keys and records", writers: guarded, finance: "No financial ledger mutation is required", defer: policy },
  testimonials: { find: "source_review_id on subject reviews; unattributed manual copies require manual content review", disclose: "Source linkage and consent/publication fields; staff-curated quote/author text excluded from automatic disclosure", erase: "Delete source-linked testimonials; manually copied content awaits separate review; tombstone source and testimonial", writers: guarded + "; persisted source ids checked on id-only writes", finance: "No financial ledger mutation is required", defer: policy + "; manual copies are not certified by automatic erasure" },
  email_preferences: { find: "customer_id and exact case-folded profile email; all linked-provider email aliases identified for separate review", disclose: "Subject preferences and consent dates; no staff-only metadata or another account's email records", erase: "Delete supported preferences; retain recipient digest suppression and tombstones", writers: guarded + "; sendMarketingEmail and preference writes check suppression", finance: "No marketing permission may be restored by erasure", defer: policy + "; unverified/differing aliases block erasure and require applicable records reviewed separately" },
  stock_alerts: { find: "customer_id, or exact case-folded address for a guest request (the address the shopper typed); both are the subject's own", disclose: "Product and variant ids, status and dates only; the address is the subject's own and no other shopper's request is shown", erase: "Hard-delete the request rows (they hold an address); no order, payment or ledger row is involved", writers: guarded + "; requests and confirmations go through the email lifecycle module with suppression checks", finance: "No money, ledger or order link: nothing to retain for finance", defer: "No blocker: erasure removes every request for the subject; a request still waiting is simply closed" },
  abandoned_carts: { find: "customer_id or exact case-folded profile email; restored/recovered cart/order links retained in inventory", disclose: "Allowlisted reminder data; recovery links require independently owned parent inventory: " + RECOVERY_EXPORT_LINKS.map((link) => `${link.field} -> ${link.parent}; dependent fields: ${link.dependent.join(", ") || "none"}`).join("; ") + "; no arbitrary notification content", erase: "Delete reminder rows; anonymise inventoried cart; retain suppression/tombstones", writers: guarded + "; reminder sending shares recipient/data locks", finance: "Keep recovered order/payment amounts and links separately", defer: policy + "; aliases and completed-cart delivery addresses block" },
  email_suppressions: { find: "Raw/profile email and recipient hash; record, customer, legacy-user/order, provider-subject and recovery namespaces", disclose: "Raw suppression allowlist only; never digest/source manifests or internal suppression membership", erase: "Replace raw entries with recipient digests; keep independent record/provider/import digests; remove recovery manifest only after success", writers: guarded + "; all email senders check recipient hash under shared lock", finance: "Failed erasure must not reopen auth, mail, imports or paid-record links", defer: policy + "; marker retention/new-registration policy remains DR4" },
  visitors: { find: "visitor.customer_id on subject; browser linkage proves neither personal history nor purchase ownership", disclose: "No automatic visitor profile or browser-history disclosure; shared browser ownership cannot be established", erase: "Delete linked visitors/events and tombstone canonical vis_ ids; retain anonymous daily aggregates", writers: guarded + "; canonical visitor_id AND vid checked; SQL link upsert/update/event recheck under lock", finance: "Never use visitor linkage to disclose or modify another shopper's financial order", defer: policy + "; owned purchase discovery uses inventoried order ids separately" },
  visitor_events: { find: "Linked visitor_id AND inventoried subject order_id, including events on another/unlinked visitor", disclose: "Only purchase events whose order_id is owned; only id/type/order/date/value/currency; omit visitor/session/history/geo/hash fields", erase: "Delete inventoried events and tombstone record ids; do not relink another visitor", writers: guarded + "; SQL link writes and beacon middleware check canonical ids", finance: "Underlying orders, payouts and aggregate statistics remain separate", defer: policy + "; unowned purchase/history excluded even if browser linked" },
  order_changes: { find: "Subject order_id; status checked independently of parent status or delivery address", disclose: "Version/status/action linkage dates only; no staff notes, descriptions, declined reasons or metadata", erase: "Eligible terminal changes scrub mutable text/metadata and tombstone; unresolved changes, refunds and staff flags remain intact", writers: guarded + "; register/confirm/decline/cancel/apply/revert callbacks guarded", finance: "Do not interrupt pending changes, disputes, returns, claims, exchanges or refunds", defer: policy + "; anything outside confirmed/declined/canceled blocks; retention/legal holds remain undecided" },
  order_item_versions: { find: "Every stored subject order_id item version and its underlying line-item/tax/adjustment relations", disclose: "Version quantities and economic item allowlists; no metadata or staff-only text", erase: "Clear supported metadata on versions and nested items/tax/adjustments; retain economic history; tombstone", writers: guarded, finance: "Keep ordered, fulfilled, delivered and returned quantities for reconciliation", defer: policy + "; parent order/after-sales/reservation gates apply" },
  order_shipping_versions: { find: "Every stored subject order_id shipping version and underlying method/tax/adjustment relations", disclose: "Method money fields and version ids only; no metadata/data/staff description", erase: "Clear supported method metadata/data/descriptions; retain amounts and versions; tombstone", writers: guarded, finance: "Keep shipping/tax/adjustment amounts and links", defer: policy + "; parent delivery/after-sales gates apply" },
  order_transactions: { find: "Subject order_id, including claim/return/exchange transactions", disclose: "Amount/currency and opaque ids only; references and staff text excluded", erase: "Retain financial row unchanged; unsupported references block; tombstone", writers: guarded, finance: "Never change payment/refund/claim transaction amounts", defer: policy + "; reference or reference_id needs approved retention" },
  order_credit_lines: { find: "Subject order_id and all credit-line versions", disclose: "Amount and opaque ids only; metadata and staff/reference text excluded", erase: "Clear supported metadata; retain amount and line; tombstone", writers: guarded, finance: "Keep credit/refund accounting intact", defer: policy + "; reference/reference_id or open after-sales blocks" },
  order_change_actions: { find: "Subject order_id and associated order-change id", disclose: "Allowlisted action/version/amount ids; never details, internal_note or staff identities", erase: "Retain action history unchanged; unsupported details/internal_note block; tombstone", writers: guarded, finance: "Keep applied actions and financial amounts so changes reconcile", defer: policy + "; open after-sales and retained dispute text require treatment" },
  returns: { find: "Subject order_id; return items and associated claims/exchanges", disclose: "Return status/dates/item financial allowlists; no notes, images, metadata or staff identity", erase: "Eligible closed return metadata and item notes cleared; retain financial rows; tombstone", writers: guarded + "; receive/cancelReturn callbacks guarded", finance: "Return receipts/refunds must finish without evidence loss", defer: policy + "; open/requested/partially_received/unknown status blocks independent of order status" },
  claims: { find: "Subject order_id; claim and additional items and images", disclose: "Claim amount/type and item quantity/reason allowlists; no notes/images/staff identity/metadata", erase: "Only eligible canceled claims scrub metadata/item notes; retain financial records; attachments block", writers: guarded + "; create/cancelClaim callbacks guarded", finance: "Claims have no reliable completion state here; preserve work/evidence until approved treatment", defer: policy + "; every uncanceled claim and any image attachment blocks" },
  exchanges: { find: "Subject order_id; exchange additional items and related return", disclose: "Exchange difference and item quantity/price allowlists; no staff notes/metadata", erase: "Only eligible canceled exchanges scrub metadata/item notes; retain financial records; tombstone", writers: guarded + "; create/cancelExchange callbacks guarded", finance: "Exchange fulfillment/refund/difference-due must finish first", defer: policy + "; every uncanceled exchange blocks" },
  inventory_movements: { find: "Subject order_id; staff subjects also require actor/manual review separately", disclose: "Economic stock movements only; no note, actor identity, ref or import diagnostics", erase: "Retain immutable movement; never update/delete; tombstone inventoried ids", writers: guarded, finance: "Stock before/after and financial order links remain reconcilable", defer: policy + "; immutable note requires counsel treatment" },
  payment_collections: { find: "Subject order/cart payment-collection module links", disclose: "Allowlisted money, status and dates; no metadata/provider diagnostics", erase: "Clear supported metadata; retain collection/links and tombstones", writers: guarded, finance: "Keep authorization/capture/refund totals and links", defer: policy + "; unresolved payment/refund/provider work blocks" },
  payments: { find: "Subject payment_collection_id; include captures and refunds", disclose: "Payment/capture/refund money allowlists and reviewed provider keys; credentials, staff notes and metadata excluded", erase: "Keep financial rows; clear supported metadata/refund note; payload data blocks; tombstone", writers: guarded, finance: "Never execute capture, cancellation or refund as an erasure step", defer: policy + "; any provider payload requires approved retention; after-sales work remains gated" },
  payment_sessions: { find: "Subject payment_collection_id; related crypto-used transactions", disclose: "Explicit payment session/provider-key allowlist; no credentials, metadata or diagnostics", erase: "Retain sessions; any data payload blocks; tombstone", writers: guarded, finance: "Do not lose a pending authorization or received transfer", defer: policy + "; provider payload/context/metadata needs approved field treatment" },
  cashapp_payments: { find: "Subject payment_collection_id and retained order/cart/customer financial links", disclose: "Allowlisted instructions/status and shopper report fields; no staff text, buyer/IP digest or staff identity", erase: "Clear shopper report/contact digests/staff note/cancel reason; retain payment and tombstones", writers: guarded, finance: "Keep capture/txn/reference/amount associations for reconciliation", defer: policy + "; anything outside captured/canceled blocks; immutable event content also gated" },
  cashapp_events: { find: "Subject cashapp_payment_id", disclose: "Action/actor type and reviewed report money keys only; never actor id or staff details", erase: "Retain immutable event history unchanged; unsupported details/customer actor id block", writers: guarded, finance: "Payment audit evidence remains append-only", defer: policy + "; retained details require counsel treatment" },
  crypto_states: { find: "Subject cart_id and its payment session/collection links", disclose: "Allowlisted transaction/status/date/amount fields; no error/orphan diagnostics", erase: "Retain ledger state; unsupported diagnostics block; tombstone", writers: guarded, finance: "Never lose or cancel received/pending transfers", defer: policy + "; outside completed/closed/expired/idle or any last_error/orphan blocks" },
  crypto_slots: { find: "Subject payment_collection_id", disclose: "Allowlisted receiving wallet/chain/quote money/date fields; no arbitrary metadata", erase: "Retain slot ledger unchanged; tombstone", writers: guarded, finance: "Keep exact-amount reservation and expiry uniqueness to prevent double attribution", defer: policy + "; parent payment work blocks" },
  crypto_transactions: { find: "Subject payment_session_id", disclose: "Allowlisted chain/hash/address/expected and received money/status", erase: "Retain unique used-transaction ledger unchanged; tombstone", writers: guarded, finance: "A transfer cannot be credited twice after erasure", defer: policy + "; parent payment work blocks" },
  fulfillments: { find: "Subject order-fulfillment AND return-fulfillment links; include soft-deleted parents; delivery address, items and labels", disclose: "Owned delivery fields and money/item allowlists only; no provider data/metadata/staff identity", erase: "Keep intact: any fulfillment/delivery address blocks automated erasure", writers: guarded + "; delivery/shipment/return fulfillment callbacks guarded", finance: "Preserve delivery receipts, open shipment, return and carrier evidence", defer: "DR5 approved enforceable archive/retention mechanism required, regardless of age or terminal order state" },
  account_holders: { find: "Customer-account-holder module link AND exact case-folded profile email; aliases require separate identity review", disclose: "Allowlisted email/external id only; no provider data or metadata", erase: "Keep intact: saved provider accounts block erasure", writers: guarded, finance: "External provider payment obligations require separate handling", defer: "Saved provider account deletion and retention decision required before erasure" },
  notifications: { find: "Exact case-folded profile email AND every linked emailpass entity_id/provider metadata/verification email", disclose: "Primary verified recipient notification allowlist only; alias recipients await separate review; never payload/provider diagnostics", erase: "Delete eligible inventoried notifications; suppress every applicable recipient before deletion; aliases block until reviewed", writers: guarded + "; recipient/data locks span sending and suppression checks", finance: "Transactional mail cannot restore erased recipients or auth access", defer: policy + "; different linked aliases block before any marker or erasure write" },
  staff_notes: { find: "Subject customer/order target_id; staff authors require separate staff-subject review", disclose: "Excluded automatically: all staff-authored body and author identity need reviewed disclosure", erase: "Delete subject-targeted mutable notes and tombstone ids", writers: guarded, finance: "Immutable staff audit is retained separately", defer: policy + "; DR3 mutable-note/dispute retention policy remains required" },
  staff_flags: { find: "Subject customer/order target_id; staff setters/resolvers require separate staff-subject review", disclose: "Excluded automatically: reason, staff identities and flags need reviewed disclosure", erase: "Delete eligible resolved subject-targeted flags and tombstone ids; unresolved flags block", writers: guarded, finance: "Immutable staff audit is retained separately", defer: policy + "; DR3 mutable-note/dispute retention policy remains required" },
  staff_audit: { find: "Subject customer/order target_id; staff actor_id and unlinked content require separate staff review", disclose: "Action/outcome/target allowlist only; no actor, summary, changes, digests, request text or IP", erase: "Retain append-only audit with opaque ids; recovery manifests removed only after completed erasure", writers: "Audit writer never logs PII/bodies; append-only service/DB constraints apply; mutable notes use shared tombstone guard", finance: "Preserve started/failed/completed request and financial-action evidence", defer: policy + "; audit retention is a DR1/DR4 owner decision" },
  promotion_usage: { find: "Exact customer_id or case-folded profile email attribute_value; aliases require review", disclose: "Only subject's matching value/usage/opaque budget id; no other shoppers", erase: "Retain and block, never reset a redemption limit; tombstone only after approved future treatment", writers: guarded + "; registerUsage/revertUsage guarded", finance: "Do not reset redemption limits or permit a second discount", defer: "DR6 approved purpose-limited counter treatment required; no automated erasure" },
  promotion_targets: { find: "Exact customer_id or case-folded profile email rule value; aliases require review", disclose: "Only requester's matching value and opaque rule id", erase: "Retain and block; never remove a restriction to broaden eligibility", writers: guarded + "; nested promotion rule mutations guarded", finance: "Shared promotion eligibility must remain unchanged", defer: "DR6 approved eligibility retention/redaction required" },
  pricing_rules: { find: "Exact customer id or case-folded profile email pricing value; aliases require separate review", disclose: "Only requester's eligibility value/attribute/opaque rule ids; no other eligible shoppers", erase: "Retain and block; do not change price/tax eligibility while erasing", writers: guarded + "; pricing rule/value mutations guarded", finance: "Shared price eligibility and tax-inclusive treatment remain unchanged", defer: "Approved personal pricing eligibility treatment required; no automated erasure" },
  pricing_list_rules: { find: "Customer/email pricing attributes with exact matching scalar values inside JSON eligibility lists", disclose: "Only subject-matching values; never another eligible customer's id/email", erase: "Retain and block; removing a personal restriction must not broaden the price list", writers: guarded + "; pricing rule/value mutations guarded", finance: "Shared price-list eligibility remains unchanged", defer: "Approved personal pricing eligibility treatment required; no automated erasure" },
  pricing_preferences: { find: "Exact customer id or case-folded profile email preference value; aliases require review", disclose: "Only subject eligibility value/attribute and tax-inclusive flag", erase: "Retain and block; do not change tax-inclusive eligibility while erasing", writers: guarded + "; pricing preference mutations guarded", finance: "Price/tax calculations remain unchanged", defer: "Approved personal pricing eligibility treatment required; no automated erasure" },
  manual_staff: { find: "Staff user/actor/created_by/updated_by fields or manual content review; no safe automatic customer attribution", disclose: "Separate verified staff-subject response with reviewed redaction; exclude staff records and other people from customer export", erase: "Retain untouched by customer erasure; staff access, credential, evidence and retention treatment require separate approved procedure", writers: "Staff-only writers and permission gate; no automatic customer tombstone bypass is granted", finance: "Staff/payee/audit accountability must survive a customer request", defer: "DR1/DR3 staff disclosure and retention review; customer tool cannot certify this separate response" },
  ip_lookup_cache: { find: "ip_key (IPv4 address or IPv6 /64) carried by the subject's inventoried visitor and visitor_event rows, read before they are deleted; a key another kept visitor or event still carries is shared by everyone behind that address", disclose: "No automatic disclosure: the network location of an address is shared by every visitor behind it and proves no personal ownership; the subject's own raw IP stays out of exports like the rest of the browser history", erase: "Delete the cache rows of the subject's keys that no visitor or event other than the subject's own carries, before the subject's events and visitors are deleted (so a retry after a later failure finds the keys again), under the ipinfo fetch lock; shared rows are kept; retention also deletes any row nothing refers to after one day", writers: "Ingestion upserts a key only after the visitor and event tombstone checks under the shared data lock; the enrichment job re-reads its claimed rows under the same fetch lock before calling ipinfo and only updates rows that still exist, so an erased address is never sent", finance: "No money, order, stock or ledger data", defer: policy },
  lookup_counters: { find: "No personal selector: per-second lookup counts and the plan field groups per token digest; no address, visitor, customer or order id", disclose: "Nothing to disclose to a customer", erase: "Retain; lookup counts older than two days are deleted by retention", writers: "Enrichment job and retention only; adding an address or person column requires a new treatment review", finance: "No money, order or stock data", defer: "Any change to the reviewed columns requires classification before the schema gate passes" },
  manual_operations: { find: "Catalogue/settings/import/file/free-text/JSON records need manual content review if they contain a person; no safe customer selector", disclose: "No automatic customer disclosure of unrestricted operational text, files or other people's identifiers", erase: "Retain shared configuration/catalogue; any person copied into files/text requires separately approved redaction and archive treatment", writers: "Operational writers must not copy customer/staff PII into unrestricted catalogue/settings/log fields", finance: "Shared prices, stock, tax/shipping rules and audit/import evidence remain unchanged", defer: "Separate content/provider/archive review required; automated tool does not certify unattributed copies" },
  derived_storage: { find: "Workflow/index/search/cache/event payloads may hold subject ids or personal content; identify source entity/id and review copies separately", disclose: "Exclude internal execution/index/search/cache payloads, credentials and other people's data from automatic export", erase: "Keep derived/source copies unchanged pending source-specific invalidation and approved retention review; data-request workflow storage OFF", writers: "Data-request workflow store:false; other payload writers must exclude PII or provide an approved source deletion/invalidation treatment", finance: "Do not interrupt active order/payment/refund workflows or lose retry/reconciliation evidence", defer: "Separate derived-storage and unresolved-workflow review required before certifying a complete external response" },
  module_links: { find: "Customer/order/cart/payment/fulfillment/loyalty ids through declared module relationships; links contain opaque ids only", disclose: "Owned relation ids only; never another shopper's links or arbitrary metadata", erase: "Keep necessary financial links; hard-deleted parents cascade where supported; retained profile ids are tombstoned", writers: "Module link create/update checks nested ids and email markers under the shared data lock", finance: "Order-cart/payment/fulfillment and customer-loyalty relationships must remain reconcilable", defer: policy + "; linked delivery/payment/rewards and unresolved work gates apply" },
}

// Installed core schema snapshot: every model and column must be reviewed again on upgrade.
export const CORE_MODEL_COLUMNS: Record<string, string[]> = {
  "api-key.ApiKey": ["created_at","created_by","deleted_at","id","last_used_at","redacted","revoked_at","revoked_by","salt","title","token","type","updated_at"],
  "auth.AuthIdentity": ["app_metadata","created_at","deleted_at","id","mfa_factors","mfa_recovery_codes","password_reset_tokens","provider_identities","updated_at","verifications"],
  "auth.AuthPasswordResetToken": ["auth_identity","created_at","deleted_at","entity_id","expires_at","id","provider_identity","token_hash","updated_at"],
  "auth.AuthMfaFactor": ["auth_identity","created_at","deleted_at","id","metadata","provider","provider_metadata","status","updated_at"],
  "auth.AuthMfaRecoveryCode": ["auth_identity","code_hash","created_at","deleted_at","id","updated_at"],
  "auth.ProviderIdentity": ["auth_identity","created_at","deleted_at","entity_id","id","password_reset_tokens","provider","provider_metadata","updated_at","user_metadata"],
  "auth.AuthVerification": ["auth_identity","code_provider","created_at","deleted_at","entity_id","entity_type","id","metadata","provider_metadata","requested_at","updated_at","verified_at"],
  "cart.Address": ["address_1","address_2","city","company","country_code","created_at","customer_id","deleted_at","first_name","id","last_name","metadata","phone","postal_code","province","updated_at"],
  "cart.Cart": ["billing_address","completed_at","created_at","credit_lines","currency_code","customer_id","deleted_at","discount_tax_total","discount_total","email","gift_card_tax_total","gift_card_total","id","item_subtotal","item_tax_total","item_total","items","locale","metadata","original_item_subtotal","original_item_tax_total","original_item_total","original_shipping_subtotal","original_shipping_tax_total","original_shipping_total","original_subtotal","original_tax_total","original_total","region_id","sales_channel_id","shipping_address","shipping_methods","shipping_subtotal","shipping_tax_total","shipping_total","subtotal","tax_total","total","updated_at"],
  "cart.CreditLine": ["amount","cart","created_at","deleted_at","id","metadata","raw_amount","reference","reference_id","updated_at"],
  "cart.LineItem": ["adjustments","cart","compare_at_unit_price","created_at","deleted_at","discount_tax_total","discount_total","id","is_custom_price","is_discountable","is_giftcard","is_tax_inclusive","item_subtotal","item_tax_total","item_total","metadata","original_subtotal","original_tax_total","original_total","product_collection","product_description","product_handle","product_id","product_subtitle","product_title","product_type","product_type_id","quantity","raw_compare_at_unit_price","raw_unit_price","requires_shipping","subtitle","subtotal","tax_lines","tax_total","thumbnail","title","total","unit_price","updated_at","variant_barcode","variant_id","variant_option_values","variant_sku","variant_title"],
  "cart.LineItemAdjustment": ["amount","code","created_at","deleted_at","description","id","is_tax_inclusive","item","metadata","promotion_id","provider_id","raw_amount","updated_at"],
  "cart.LineItemTaxLine": ["code","created_at","data","deleted_at","description","id","item","metadata","provider_id","rate","tax_rate_id","updated_at"],
  "cart.ShippingMethod": ["adjustments","amount","cart","created_at","data","deleted_at","description","discount_tax_total","discount_total","id","is_tax_inclusive","metadata","name","original_subtotal","original_tax_total","original_total","raw_amount","shipping_option_id","subtotal","tax_lines","tax_total","total","updated_at"],
  "cart.ShippingMethodAdjustment": ["amount","code","created_at","deleted_at","description","id","metadata","promotion_id","provider_id","raw_amount","shipping_method","updated_at"],
  "cart.ShippingMethodTaxLine": ["code","created_at","data","deleted_at","description","id","metadata","provider_id","rate","shipping_method","tax_rate_id","updated_at"],
  "currency.Currency": ["code","created_at","decimal_digits","deleted_at","name","raw_rounding","rounding","symbol","symbol_native","updated_at"],
  "customer.CustomerAddress": ["address_1","address_2","address_name","city","company","country_code","created_at","customer","deleted_at","first_name","id","is_default_billing","is_default_shipping","last_name","metadata","phone","postal_code","province","updated_at"],
  "customer.Customer": ["addresses","company_name","created_at","created_by","deleted_at","email","first_name","groups","has_account","id","last_name","metadata","phone","updated_at"],
  "customer.CustomerGroup": ["created_at","created_by","customers","deleted_at","id","metadata","name","updated_at"],
  "customer.CustomerGroupCustomer": ["created_at","created_by","customer","customer_group","deleted_at","id","metadata","updated_at"],
  "fulfillment.FulfillmentAddress": ["address_1","address_2","city","company","country_code","created_at","deleted_at","first_name","id","last_name","metadata","phone","postal_code","province","updated_at"],
  "fulfillment.Fulfillment": ["canceled_at","created_at","created_by","data","deleted_at","delivered_at","delivery_address","id","items","labels","location_id","marked_shipped_by","metadata","packed_at","provider","requires_shipping","shipped_at","shipping_option","updated_at"],
  "fulfillment.FulfillmentItem": ["barcode","created_at","deleted_at","fulfillment","id","inventory_item_id","line_item_id","quantity","raw_quantity","sku","title","updated_at"],
  "fulfillment.FulfillmentLabel": ["created_at","deleted_at","fulfillment","id","label_url","tracking_number","tracking_url","updated_at"],
  "fulfillment.FulfillmentProvider": ["created_at","deleted_at","id","is_enabled","updated_at"],
  "fulfillment.FulfillmentSet": ["created_at","deleted_at","id","metadata","name","service_zones","type","updated_at"],
  "fulfillment.GeoZone": ["city","country_code","created_at","deleted_at","id","metadata","postal_expression","province_code","service_zone","type","updated_at"],
  "fulfillment.ServiceZone": ["created_at","deleted_at","fulfillment_set","geo_zones","id","metadata","name","shipping_options","updated_at"],
  "fulfillment.ShippingOption": ["created_at","data","deleted_at","fulfillments","id","metadata","name","price_type","provider","rules","service_zone","shipping_profile","type","updated_at"],
  "fulfillment.ShippingOptionRule": ["attribute","created_at","deleted_at","id","operator","shipping_option","updated_at","value"],
  "fulfillment.ShippingOptionType": ["code","created_at","deleted_at","description","id","label","shipping_options","updated_at"],
  "fulfillment.ShippingProfile": ["created_at","deleted_at","id","metadata","name","shipping_options","type","updated_at"],
  "index.IndexData": ["created_at","data","deleted_at","id","name","staled_at","updated_at"],
  "index.IndexMetadata": ["created_at","deleted_at","entity","fields","fields_hash","id","status","updated_at"],
  "index.IndexRelation": ["child_id","child_name","created_at","deleted_at","id","parent_id","parent_name","pivot","staled_at","updated_at"],
  "index.IndexSync": ["created_at","deleted_at","entity","id","last_key","updated_at"],
  "inventory.InventoryItem": ["created_at","deleted_at","description","height","hs_code","id","length","location_levels","material","metadata","mid_code","origin_country","requires_shipping","reservation_items","reserved_quantity","sku","stocked_quantity","thumbnail","title","unit_of_measure","updated_at","weight","width"],
  "inventory.InventoryLevel": ["available_quantity","created_at","deleted_at","id","incoming_quantity","inventory_item","location_id","metadata","raw_incoming_quantity","raw_reserved_quantity","raw_stocked_quantity","reserved_quantity","stocked_quantity","updated_at"],
  "inventory.ReservationItem": ["allow_backorder","created_at","created_by","deleted_at","description","external_id","id","inventory_item","line_item_id","location_id","metadata","quantity","raw_quantity","updated_at"],
  "locking-postgres.Locking": ["created_at","deleted_at","expiration","id","owner_id","updated_at"],
  "notification.Notification": ["channel","created_at","data","deleted_at","external_id","from","id","idempotency_key","original_notification_id","provider","provider_data","receiver_id","resource_id","resource_type","status","template","to","trigger_type","updated_at"],
  "notification.NotificationProvider": ["channels","created_at","deleted_at","handle","id","is_enabled","name","notifications","updated_at"],
  "order.OrderAddress": ["address_1","address_2","city","company","country_code","created_at","customer_id","deleted_at","first_name","id","last_name","metadata","phone","postal_code","province","updated_at"],
  "order.OrderClaim": ["additional_items","canceled_at","claim_items","created_at","created_by","deleted_at","display_id","id","metadata","no_notification","order","order_version","raw_refund_amount","refund_amount","return","shipping_methods","transactions","type","updated_at"],
  "order.OrderClaimItem": ["claim","created_at","deleted_at","id","images","is_additional_item","item","metadata","note","quantity","raw_quantity","reason","updated_at"],
  "order.OrderClaimItemImage": ["claim_item","created_at","deleted_at","id","metadata","updated_at","url"],
  "order.OrderCreditLine": ["amount","created_at","deleted_at","id","metadata","order","raw_amount","reference","reference_id","updated_at","version"],
  "order.OrderExchange": ["additional_items","allow_backorder","canceled_at","created_at","created_by","deleted_at","difference_due","display_id","id","metadata","no_notification","order","order_version","raw_difference_due","return","shipping_methods","transactions","updated_at"],
  "order.OrderExchangeItem": ["created_at","deleted_at","exchange","id","item","metadata","note","quantity","raw_quantity","updated_at"],
  "order.OrderLineItem": ["adjustments","compare_at_unit_price","created_at","deleted_at","id","is_custom_price","is_discountable","is_giftcard","is_tax_inclusive","metadata","product_collection","product_description","product_handle","product_id","product_subtitle","product_title","product_type","product_type_id","raw_compare_at_unit_price","raw_unit_price","requires_shipping","subtitle","tax_lines","thumbnail","title","unit_price","updated_at","variant_barcode","variant_id","variant_option_values","variant_sku","variant_title"],
  "order.OrderLineItemAdjustment": ["amount","code","created_at","deleted_at","description","id","is_tax_inclusive","item","promotion_id","provider_id","raw_amount","updated_at","version"],
  "order.OrderLineItemTaxLine": ["code","created_at","data","deleted_at","description","id","item","metadata","provider_id","rate","raw_rate","tax_rate_id","updated_at"],
  "order.Order": ["billing_address","canceled_at","created_at","credit_lines","currency_code","custom_display_id","customer_id","deleted_at","display_id","email","id","is_draft_order","items","locale","metadata","no_notification","region_id","returns","sales_channel_id","shipping_address","shipping_methods","status","summary","transactions","updated_at","version"],
  "order.OrderChange": ["actions","canceled_at","canceled_by","carry_over_promotions","change_type","claim_id","confirmed_at","confirmed_by","created_at","created_by","declined_at","declined_by","declined_reason","deleted_at","description","exchange_id","id","internal_note","metadata","no_notification","order","requested_at","requested_by","return_id","status","updated_at","version"],
  "order.OrderChangeAction": ["action","amount","applied","claim_id","created_at","deleted_at","details","exchange_id","id","internal_note","order_change","order_id","ordering","raw_amount","reference","reference_id","return_id","updated_at","version"],
  "order.OrderItem": ["compare_at_unit_price","created_at","deleted_at","delivered_quantity","fulfilled_quantity","id","item","metadata","order","quantity","raw_compare_at_unit_price","raw_delivered_quantity","raw_fulfilled_quantity","raw_quantity","raw_return_dismissed_quantity","raw_return_received_quantity","raw_return_requested_quantity","raw_shipped_quantity","raw_unit_price","raw_written_off_quantity","return_dismissed_quantity","return_received_quantity","return_requested_quantity","shipped_quantity","unit_price","updated_at","version","written_off_quantity"],
  "order.OrderShipping": ["claim","created_at","deleted_at","exchange","id","order","return","shipping_method","updated_at","version"],
  "order.OrderSummary": ["created_at","deleted_at","id","order","totals","updated_at","version"],
  "order.Return": ["canceled_at","claim","created_at","created_by","deleted_at","display_id","exchange","id","items","location_id","metadata","no_notification","order","order_version","raw_refund_amount","received_at","refund_amount","requested_at","shipping_methods","status","transactions","updated_at"],
  "order.ReturnItem": ["created_at","damaged_quantity","deleted_at","id","item","metadata","note","quantity","raw_damaged_quantity","raw_quantity","raw_received_quantity","reason","received_quantity","return","updated_at"],
  "order.ReturnReason": ["created_at","deleted_at","description","id","label","metadata","parent_return_reason","return_reason_children","updated_at","value"],
  "order.OrderShippingMethod": ["adjustments","amount","created_at","data","deleted_at","description","id","is_custom_amount","is_tax_inclusive","metadata","name","raw_amount","shipping_option_id","tax_lines","updated_at"],
  "order.OrderShippingMethodAdjustment": ["amount","code","created_at","deleted_at","description","id","promotion_id","provider_id","raw_amount","shipping_method","updated_at","version"],
  "order.OrderShippingMethodTaxLine": ["code","created_at","data","deleted_at","description","id","metadata","provider_id","rate","raw_rate","shipping_method","tax_rate_id","updated_at"],
  "order.OrderTransaction": ["amount","claim","created_at","currency_code","deleted_at","exchange","id","order","raw_amount","reference","reference_id","return","updated_at","version"],
  "payment.Capture": ["amount","created_at","created_by","deleted_at","id","metadata","payment","raw_amount","updated_at"],
  "payment.Payment": ["amount","canceled_at","captured_at","captures","created_at","currency_code","data","deleted_at","id","metadata","payment_collection","payment_session","provider_id","raw_amount","refunds","updated_at"],
  "payment.PaymentCollection": ["amount","authorized_amount","captured_amount","completed_at","created_at","currency_code","deleted_at","id","metadata","payment_providers","payment_sessions","payments","raw_amount","raw_authorized_amount","raw_captured_amount","raw_refunded_amount","refunded_amount","status","updated_at"],
  "payment.PaymentProvider": ["created_at","deleted_at","id","is_enabled","payment_collections","updated_at"],
  "payment.PaymentSession": ["amount","authorized_at","context","created_at","currency_code","data","deleted_at","id","metadata","payment","payment_collection","provider_id","raw_amount","status","updated_at"],
  "payment.Refund": ["amount","created_at","created_by","deleted_at","id","metadata","note","payment","raw_amount","refund_reason","updated_at"],
  "payment.RefundReason": ["code","created_at","deleted_at","description","id","label","metadata","refunds","updated_at"],
  "payment.AccountHolder": ["created_at","data","deleted_at","email","external_id","id","metadata","provider_id","updated_at"],
  "pricing.Price": ["amount","created_at","currency_code","deleted_at","id","max_quantity","min_quantity","price_list","price_rules","price_set","raw_amount","raw_max_quantity","raw_min_quantity","rules_count","title","updated_at"],
  "pricing.PriceList": ["created_at","deleted_at","description","ends_at","id","metadata","price_list_rules","prices","rules_count","starts_at","status","title","type","updated_at"],
  "pricing.PriceListRule": ["attribute","created_at","deleted_at","id","price_list","updated_at","value"],
  "pricing.PriceRule": ["attribute","created_at","deleted_at","id","operator","price","priority","updated_at","value"],
  "pricing.PriceSet": ["created_at","deleted_at","id","prices","updated_at"],
  "pricing.PricePreference": ["attribute","created_at","deleted_at","id","is_tax_inclusive","updated_at","value"],
  "product.Product": ["categories","collection","created_at","deleted_at","description","discountable","external_id","handle","height","hs_code","id","images","is_giftcard","length","material","metadata","mid_code","options","origin_country","product_options","status","subtitle","tags","thumbnail","title","type","updated_at","variants","weight","width"],
  "product.ProductCategory": ["category_children","created_at","deleted_at","description","external_id","handle","id","is_active","is_internal","metadata","mpath","name","parent_category","products","rank","updated_at"],
  "product.ProductCollection": ["created_at","deleted_at","external_id","handle","id","metadata","products","title","updated_at"],
  "product.ProductImage": ["created_at","deleted_at","id","metadata","product","rank","updated_at","url","variants"],
  "product.ProductOption": ["created_at","deleted_at","id","is_exclusive","metadata","products","title","updated_at","values"],
  "product.ProductProductOption": ["created_at","deleted_at","id","product","product_option","updated_at","values"],
  "product.ProductProductOptionValue": ["created_at","deleted_at","id","product_option_value","product_product_option","updated_at"],
  "product.ProductOptionValue": ["created_at","deleted_at","id","metadata","option","product_options","rank","updated_at","value","variants"],
  "product.ProductTag": ["created_at","deleted_at","external_id","id","metadata","products","updated_at","value"],
  "product.ProductType": ["created_at","deleted_at","external_id","id","metadata","products","updated_at","value"],
  "product.ProductVariant": ["allow_backorder","barcode","created_at","deleted_at","ean","height","hs_code","id","images","length","manage_inventory","material","metadata","mid_code","options","origin_country","product","sku","thumbnail","title","upc","updated_at","variant_rank","weight","width"],
  "product.ProductVariantProductImage": ["created_at","deleted_at","id","image","updated_at","variant"],
  "promotion.ApplicationMethod": ["allocation","apply_to_quantity","buy_rules","buy_rules_min_quantity","created_at","currency_code","deleted_at","id","max_quantity","promotion","raw_value","target_rules","target_type","type","updated_at","value"],
  "promotion.Campaign": ["budget","campaign_identifier","created_at","deleted_at","description","ends_at","id","name","promotions","starts_at","updated_at"],
  "promotion.CampaignBudget": ["attribute","campaign","created_at","currency_code","deleted_at","id","limit","raw_limit","raw_used","type","updated_at","usages","used"],
  "promotion.Promotion": ["application_method","campaign","code","created_at","deleted_at","id","is_automatic","is_tax_inclusive","limit","metadata","rules","status","type","updated_at","used"],
  "promotion.PromotionRule": ["attribute","created_at","deleted_at","description","id","method_buy_rules","method_target_rules","operator","promotions","updated_at","values"],
  "promotion.PromotionRuleValue": ["created_at","deleted_at","id","promotion_rule","updated_at","value"],
  "promotion.CampaignBudgetUsage": ["attribute_value","budget","created_at","deleted_at","id","raw_used","updated_at","used"],
  "rbac.RbacPolicy": ["created_at","deleted_at","description","id","key","metadata","name","operation","resource","updated_at"],
  "rbac.RbacRole": ["created_at","deleted_at","description","id","metadata","name","parents","policies","updated_at"],
  "rbac.RbacRoleParent": ["created_at","deleted_at","id","metadata","parent","role","updated_at"],
  "rbac.RbacRolePolicy": ["created_at","deleted_at","id","metadata","policy","role","updated_at"],
  "region.Country": ["created_at","deleted_at","display_name","iso_2","iso_3","metadata","name","num_code","region","updated_at"],
  "region.Region": ["automatic_taxes","countries","created_at","currency_code","deleted_at","id","metadata","name","updated_at"],
  "sales-channel.SalesChannel": ["created_at","deleted_at","description","id","is_disabled","metadata","name","updated_at"],
  "search.SearchIndex": ["active_version","created_at","deleted_at","id","name","updated_at","versions"],
  "search.SearchIndexVersion": ["created_at","definition_hash","deleted_at","id","physical_name","provider","search_index","status","syncs","updated_at","version"],
  "search.SearchIndexSync": ["completed_at","created_at","deleted_at","documents_synced","error","filters","id","job_id","last_key","resumable","search_index_version","started_at","status","updated_at"],
  "settings.ViewConfiguration": ["configuration","created_at","deleted_at","entity","id","is_system_default","name","updated_at","user_id"],
  "settings.UserPreference": ["created_at","deleted_at","id","key","updated_at","user_id","value"],
  "settings.PropertyLabel": ["created_at","deleted_at","description","entity","id","label","property","updated_at"],
  "settings.LayoutConfiguration": ["configuration","created_at","deleted_at","id","is_system_default","updated_at","user_id","zone"],
  "stock-location.StockLocation": ["address","created_at","deleted_at","id","metadata","name","updated_at"],
  "stock-location.StockLocationAddress": ["address_1","address_2","city","company","country_code","created_at","deleted_at","id","metadata","phone","postal_code","province","stock_locations","updated_at"],
  "store.Store": ["created_at","default_location_id","default_region_id","default_sales_channel_id","deleted_at","id","metadata","name","supported_currencies","supported_locales","updated_at"],
  "store.StoreCurrency": ["created_at","currency_code","deleted_at","id","is_default","store","updated_at"],
  "store.StoreLocale": ["created_at","deleted_at","id","locale_code","store","updated_at"],
  "tax.TaxRate": ["code","created_at","created_by","deleted_at","id","is_combinable","is_default","metadata","name","rate","rules","tax_region","updated_at"],
  "tax.TaxRegion": ["children","country_code","created_at","created_by","deleted_at","id","metadata","parent","provider","province_code","tax_rates","updated_at"],
  "tax.TaxRateRule": ["created_at","created_by","deleted_at","id","metadata","reference","reference_id","tax_rate","updated_at"],
  "tax.TaxProvider": ["created_at","deleted_at","id","is_enabled","regions","updated_at"],
  "translation.Translation": ["created_at","deleted_at","id","locale_code","reference","reference_id","translated_field_count","translations","updated_at"],
  "translation.Locale": ["code","created_at","deleted_at","id","name","updated_at"],
  "translation.Settings": ["created_at","deleted_at","entity_type","fields","id","is_active","updated_at"],
  "user.User": ["avatar_url","created_at","deleted_at","email","first_name","id","last_name","metadata","updated_at"],
  "user.Invite": ["accepted","created_at","deleted_at","email","expires_at","id","metadata","token","updated_at"],
  "workflow-engine-inmemory.WorkflowExecution": ["context","created_at","deleted_at","execution","id","retention_time","run_id","state","transaction_id","updated_at","workflow_id"],
  "workflow-engine-redis.WorkflowExecution": ["context","created_at","deleted_at","execution","id","retention_time","run_id","state","transaction_id","updated_at","workflow_id"],
}
const CORE_TREATMENTS: Record<string, string> = {
  "api-key.ApiKey": "manual_staff",
  "auth.AuthIdentity": "auth_identities",
  "auth.AuthPasswordResetToken": "auth_identities",
  "auth.AuthMfaFactor": "auth_identities",
  "auth.AuthMfaRecoveryCode": "auth_identities",
  "auth.ProviderIdentity": "auth_identities",
  "auth.AuthVerification": "auth_identities",
  "cart.Address": "carts",
  "cart.Cart": "carts",
  "cart.CreditLine": "cart_credit_lines",
  "cart.LineItem": "carts",
  "cart.LineItemAdjustment": "carts",
  "cart.LineItemTaxLine": "carts",
  "cart.ShippingMethod": "carts",
  "cart.ShippingMethodAdjustment": "carts",
  "cart.ShippingMethodTaxLine": "carts",
  "currency.Currency": "manual_operations",
  "customer.CustomerAddress": "customer_addresses",
  "customer.Customer": "customer",
  "customer.CustomerGroup": "manual_operations",
  "customer.CustomerGroupCustomer": "customer_group_memberships",
  "fulfillment.FulfillmentAddress": "fulfillments",
  "fulfillment.Fulfillment": "fulfillments",
  "fulfillment.FulfillmentItem": "fulfillments",
  "fulfillment.FulfillmentLabel": "fulfillments",
  "fulfillment.FulfillmentProvider": "manual_operations",
  "fulfillment.FulfillmentSet": "manual_operations",
  "fulfillment.GeoZone": "manual_operations",
  "fulfillment.ServiceZone": "manual_operations",
  "fulfillment.ShippingOption": "manual_operations",
  "fulfillment.ShippingOptionRule": "manual_operations",
  "fulfillment.ShippingOptionType": "manual_operations",
  "fulfillment.ShippingProfile": "manual_operations",
  "index.IndexData": "derived_storage",
  "index.IndexMetadata": "derived_storage",
  "index.IndexRelation": "derived_storage",
  "index.IndexSync": "derived_storage",
  "inventory.InventoryItem": "manual_operations",
  "inventory.InventoryLevel": "manual_operations",
  "inventory.ReservationItem": "inventory_reservations",
  "locking-postgres.Locking": "derived_storage",
  "notification.Notification": "notifications",
  "notification.NotificationProvider": "manual_operations",
  "order.OrderAddress": "orders",
  "order.OrderClaim": "claims",
  "order.OrderClaimItem": "claims",
  "order.OrderClaimItemImage": "claims",
  "order.OrderCreditLine": "order_credit_lines",
  "order.OrderExchange": "exchanges",
  "order.OrderExchangeItem": "exchanges",
  "order.OrderLineItem": "order_item_versions",
  "order.OrderLineItemAdjustment": "order_item_versions",
  "order.OrderLineItemTaxLine": "order_item_versions",
  "order.Order": "orders",
  "order.OrderChange": "order_changes",
  "order.OrderChangeAction": "order_change_actions",
  "order.OrderItem": "order_item_versions",
  "order.OrderShipping": "order_shipping_versions",
  "order.OrderSummary": "order_summaries",
  "order.Return": "returns",
  "order.ReturnItem": "returns",
  "order.ReturnReason": "manual_operations",
  "order.OrderShippingMethod": "order_shipping_versions",
  "order.OrderShippingMethodAdjustment": "order_shipping_versions",
  "order.OrderShippingMethodTaxLine": "order_shipping_versions",
  "order.OrderTransaction": "order_transactions",
  "payment.Capture": "payments",
  "payment.Payment": "payments",
  "payment.PaymentCollection": "payment_collections",
  "payment.PaymentProvider": "manual_operations",
  "payment.PaymentSession": "payment_sessions",
  "payment.Refund": "payments",
  "payment.RefundReason": "manual_operations",
  "payment.AccountHolder": "account_holders",
  "pricing.Price": "manual_operations",
  "pricing.PriceList": "manual_operations",
  "pricing.PriceListRule": "pricing_list_rules",
  "pricing.PriceRule": "pricing_rules",
  "pricing.PriceSet": "manual_operations",
  "pricing.PricePreference": "pricing_preferences",
  "product.Product": "manual_operations",
  "product.ProductCategory": "manual_operations",
  "product.ProductCollection": "manual_operations",
  "product.ProductImage": "manual_operations",
  "product.ProductOption": "manual_operations",
  "product.ProductProductOption": "manual_operations",
  "product.ProductProductOptionValue": "manual_operations",
  "product.ProductOptionValue": "manual_operations",
  "product.ProductTag": "manual_operations",
  "product.ProductType": "manual_operations",
  "product.ProductVariant": "manual_operations",
  "product.ProductVariantProductImage": "manual_operations",
  "promotion.ApplicationMethod": "manual_operations",
  "promotion.Campaign": "manual_operations",
  "promotion.CampaignBudget": "manual_operations",
  "promotion.Promotion": "manual_operations",
  "promotion.PromotionRule": "manual_operations",
  "promotion.PromotionRuleValue": "promotion_targets",
  "promotion.CampaignBudgetUsage": "promotion_usage",
  "rbac.RbacPolicy": "manual_staff",
  "rbac.RbacRole": "manual_staff",
  "rbac.RbacRoleParent": "manual_staff",
  "rbac.RbacRolePolicy": "manual_staff",
  "region.Country": "manual_operations",
  "region.Region": "manual_operations",
  "sales-channel.SalesChannel": "manual_operations",
  "search.SearchIndex": "derived_storage",
  "search.SearchIndexVersion": "derived_storage",
  "search.SearchIndexSync": "derived_storage",
  "settings.ViewConfiguration": "manual_staff",
  "settings.UserPreference": "manual_staff",
  "settings.PropertyLabel": "manual_staff",
  "settings.LayoutConfiguration": "manual_staff",
  "stock-location.StockLocation": "manual_operations",
  "stock-location.StockLocationAddress": "manual_operations",
  "store.Store": "manual_operations",
  "store.StoreCurrency": "manual_operations",
  "store.StoreLocale": "manual_operations",
  "tax.TaxRate": "manual_operations",
  "tax.TaxRegion": "manual_operations",
  "tax.TaxRateRule": "manual_operations",
  "tax.TaxProvider": "manual_operations",
  "translation.Translation": "manual_operations",
  "translation.Locale": "manual_operations",
  "translation.Settings": "manual_operations",
  "user.User": "manual_staff",
  "user.Invite": "manual_staff",
  "workflow-engine-inmemory.WorkflowExecution": "derived_storage",
  "workflow-engine-redis.WorkflowExecution": "derived_storage",
}

// Core id-only link table definitions, including unregistered claim/exchange financial definitions and staff links.
export const CORE_LINK_COLUMNS: Record<string, string[]> = {
  "cart_payment_collection": ["cart_id","id","payment_collection_id"],
  "cart_promotion": ["cart_id","id","promotion_id"],
  "customer_account_holder": ["account_holder_id","customer_id","id"],
  "location_fulfillment_provider": ["fulfillment_provider_id","id","stock_location_id"],
  "location_fulfillment_set": ["fulfillment_set_id","id","stock_location_id"],
  "invite_rbac_role": ["id","invite_id","rbac_role_id"],
  "order_cart": ["cart_id","id","order_id"],
  "order_claim_payment_collection": ["claim_id","id","payment_collection_id"],
  "order_exchange_payment_collection": ["exchange_id","id","payment_collection_id"],
  "order_fulfillment": ["fulfillment_id","id","order_id"],
  "order_payment_collection": ["id","order_id","payment_collection_id"],
  "order_promotion": ["id","order_id","promotion_id"],
  "return_fulfillment": ["fulfillment_id","id","return_id"],
  "product_sales_channel": ["id","product_id","sales_channel_id"],
  "product_shipping_profile": ["id","product_id","shipping_profile_id"],
  "product_variant_inventory_item": ["id","inventory_item_id","variant_id"],
  "product_variant_price_set": ["id","price_set_id","variant_id"],
  "publishable_api_key_sales_channel": ["id","publishable_key_id","sales_channel_id"],
  "region_payment_provider": ["id","payment_provider_id","region_id"],
  "sales_channel_stock_location": ["id","sales_channel_id","stock_location_id"],
  "shipping_option_price_set": ["id","price_set_id","shipping_option_id"],
  "user_rbac_role": ["id","rbac_role_id","user_id"],
}

// Selectors use the execution inventory. A changed relationship also requires a document review.
export const DATA_INVENTORY: Record<string, TableTreatment> = {}
for (const [table, model] of Object.entries(MODEL_COVERAGE)) {
  const section = model.section ?? (table === "ip_info" ? "ip_lookup_cache" : ["ip_lookup_usage", "ip_lookup_health"].includes(table) ? "lookup_counters" : ["staff_api_key_role", "staff_role_assignment", "forecast_brief", "forecast_setting", "stock_import", "listing_generation", "coa_extraction", "lab_import", "strain_profile", "operating_cost"].includes(table) ? "manual_staff" : "manual_operations")
  const treatment = treatments[section]
  if (!treatment) throw new Error("Unreviewed personal-data section")
  const selectors = SOURCES.filter((source) => source.section === section).map((source) => `${source.module}.${source.entity} ${source.field} <- ${source.parent}${source.parentField ? "." + source.parentField : ""}`)
  DATA_INVENTORY[`custom.${table}`] = { ...treatment, find: treatment.find + (selectors.length ? `; Selectors: ${selectors.join("; ")}` : "") }
}
for (const [table, section] of Object.entries(CORE_TREATMENTS)) {
  if (!treatments[section]) throw new Error("Unreviewed core personal-data table")
  DATA_INVENTORY[table] = { ...treatments[section] }
}
for (const [name, columns] of Object.entries(CORE_LINK_COLUMNS)) {
  const section = columns.some((field) => ["customer_id", "order_id", "cart_id", "return_id", "claim_id", "exchange_id"].includes(field)) ? "module_links" : columns.some((field) => ["user_id", "invite_id", "publishable_key_id"].includes(field)) ? "manual_staff" : "manual_operations"
  DATA_INVENTORY[`links.${name}`] = { ...treatments[section], find: treatments[section].find + `; Link keys: ${columns.join(", ")}` }
}
DATA_INVENTORY["links.custom.customer-loyalty-account"] = { ...treatments.module_links }
DATA_INVENTORY["links.custom.product-strain-profile"] = { ...treatments.manual_operations }
DATA_INVENTORY["links.custom.shipping-account-customer"] = { ...treatments.module_links }
DATA_INVENTORY["links.custom.shipping-account-order"] = { ...treatments.module_links }
// Shipping account assignments hold customer/order ids and match digests but have no automatic selector yet: honest manual treatment.
for (const table of ["shipping_assignment", "shipping_reassignment"]) {
  DATA_INVENTORY[`custom.${table}`] = {
    find: "Staff-only rows keyed by customer_id, order_customer_id/order_id or customer_ids/person_keys, plus keyed HMAC-SHA-256 digests (with their key id) of the normalised email, phone and street+unit+ZIP; NOT an automatic data-request selector yet, so staff search the Shipping accounts page by customer id, email, phone or order number",
    disclose: "No automatic customer disclosure: staff decisions, reasons and other customers' grouping need reviewed redaction; digests are never exported (the admin CSV omits them)",
    erase: "Retain; not erased automatically while deletion stays locked OFF; digests of an erased address can still match a later order until an approved treatment removes or re-keys them (owner question)",
    writers: "Only the shipping-account workflows (order assignment, explicit reassignment, staff backfill CSV) write these rows; no store route writes them",
    finance: "No money, stock or order totals; the order and customer module links stay reconcilable",
    defer: policy + "; shipping-account data-request handling (selector, disclosure and digest erasure) needs an owner decision before automatic requests include it",
  }
}
DATA_INVENTORY["runtime.recommendation_snapshot"] = {
  find: "Current payload has product ids, catalogue fields, aggregate popularity/co-occurrence counts and no customer, order or visitor ids; manually review any copied catalogue personal content",
  disclose: "No automatic customer export of aggregate recommendations or shared catalogue text; no individual purchase is inferred",
  erase: "Retain aggregate snapshot; review any personal catalogue copies separately and rebuild/invalidate their source after approved redaction",
  writers: "Recommendation snapshot builder persists only the typed aggregate/product schema; introducing personal links requires inventory and deletion review",
  finance: "No money, balances, refunds or stock quantities are changed; source orders remain separately reconcilable",
  defer: "Separate source-content review required if personal text was copied into catalogue fields; automatic actions remain off pending approved full response treatment",
}

export const PLUGIN_MODEL_COLUMNS: Record<string, string[]> = {
  octocart_bridge_record: ["facts", "id", "namespace", "natural_key", "payload_hash", "scope_key", "state"],
  octocart_bridge_receipt: ["id", "payload", "payload_hash", "receipt_key", "record_id"],
  octocart_bridge_alias: ["facts", "id", "kind", "native_id", "record_id"],
}
for (const table of Object.keys(PLUGIN_MODEL_COLUMNS)) DATA_INVENTORY[`plugin.${table}`] = {
  find: "Local bundled/configured plugin table, not external provider data. Subject discovery must inspect record facts owner/cart/collection links, receipt bindings/payload and alias native ids with independent ownership; unsupported pending implementation",
  disclose: "Excluded from automatic export pending a separate reviewed local-plugin response; no raw facts, payload, bindings, credentials or other shopper links may be disclosed",
  erase: "Retain all plugin rows unchanged; defer affected erasures until subject discovery and field retention/redaction are supported and verified",
  writers: "OctocartBridgeService prepareRecord, appendReceipt, appendAlias and transition write through a separate SQL pool; purchases, bindings, native bookkeeping, reconcile jobs and channel/native payment paths call them. Generated module guards do not cover these SQL writers; supported shared-lock/tombstone treatment required before erasure",
  finance: "Preserve purchase, capture/refund, receipt and native cart/collection/order associations and immutable payload hashes; privacy actions never reverse money or remove reconciliation evidence",
  defer: "Configured local bridge or OctoSwitch/Octocart payment/session references block erasure, including captured/closed payments; dormant persisted bindings require manual review. Automatic deletion is locked OFF even with the environment switch until complete plugin discovery, writer and retention treatment exists",
}

// Tables plugin 0.9.0 adds over 0.5.2 (lane plugin-latest). Every feature that writes them (order copies, sub-store
// forwarding and cancel keys, stock holds and supply, Link Shield) is OFF in medusa-config.ts, so they stay empty; the
// columns are what the coverage test parses (`[]` = created by raw SQL, read the plugin migration for the columns).
export const PLUGIN_090_MODEL_COLUMNS: Record<string, string[]> = {
  octocart_guarded_kv: [],
  octocart_order_mirror: ["adopted", "attempts", "cancelled_at", "capture_differs", "copy_started_at", "currency", "delivered_at", "expected_order_id", "expiry_retry", "first_seen_at", "follow_until", "fulfillment_status", "guest_started_at", "held_detail", "held_order_id", "held_reason", "id", "last_error", "lease_until", "main_number", "main_order_id", "main_total_minor", "next_read_at", "order_id", "payment_status", "scope_key", "state", "terminal_at", "transfer_id", "unsupported", "wake_at"],
  octocart_mirror_applied: ["id", "kind", "main_order_id", "payload", "ref", "scope_key"],
  octocart_mirror_checkpoint: ["adoption_cutoff", "attention", "claim_capped", "follow_failed_at", "generation", "head_failed_at", "id", "key", "last_success_at", "order_mirror", "origin", "read_paused_until", "referrer", "request_count", "request_window", "review_attention", "scan_candidate", "scan_cursor", "scan_floor", "scan_invalid", "scan_unidentified", "scope_key", "skipped_invalid", "skipped_invalid_since", "unidentified_since", "watermark"],
  octocart_mirror_cancel_rate: [],
  octocart_mirror_cancel_key: ["ciphertext", "generation", "id", "origin", "referrer", "scope_key", "stored_at", "stored_by"],
  supply_admin_audit: [],
  supply_bucket: [],
  supply_decision: [],
  supply_hold: [],
  supply_late_check: [],
  supply_movement: [],
  supply_order_hold: [],
  supply_reconcile_report: [],
  supply_refill_rule: [],
  supply_review: [],
  supply_review_pending: [],
  supply_store: [],
  supply_store_label: [],
}
Object.assign(PLUGIN_MODEL_COLUMNS, PLUGIN_090_MODEL_COLUMNS)
for (const table of Object.keys(PLUGIN_090_MODEL_COLUMNS)) DATA_INVENTORY[`plugin.${table}`] = {
  find: "Local plugin 0.9.0 table for a feature that is OFF here (order copies, sub-store forwarding, stock holds and supply, Link Shield). Rows can name orders, carts, sessions or staff actors (order ids and numbers, order and session references, actor ids, payload json); subject discovery is not implemented",
  disclose: "Excluded from automatic export pending a reviewed local-plugin response; no payload, key ciphertext, references or actor ids are disclosed",
  erase: "Retain unchanged; defer affected erasures until subject discovery and field retention/redaction are supported and verified",
  writers: "Only the plugin's own forwarding, order-copy, stock-hold, supply and Link Shield code, through its own SQL pool or module; none runs while those features are off. Generated module guards do not cover these writers",
  finance: "Order copies, holds and supply movements are reconciliation evidence for the feature that wrote them; privacy actions never reverse money or stock",
  defer: "Review before any of these features is switched on. Automatic deletion is locked OFF even with the environment switch until plugin discovery, writer and retention treatment exists",
}

// Tables plugin 0.9.2 adds over 0.9.0 (lane plugin-092). Created by raw SQL (Migration20261206000100), so no parsed columns.
// The catalog state ledger records, per sub-store product, why it is or is not on sale: product, variant and price ids only.
export const PLUGIN_092_MODEL_COLUMNS: Record<string, string[]> = {
  octocart_catalog_state: [],
}
Object.assign(PLUGIN_MODEL_COLUMNS, PLUGIN_092_MODEL_COLUMNS)
for (const table of Object.keys(PLUGIN_092_MODEL_COLUMNS)) DATA_INVENTORY[`plugin.${table}`] = {
  find: "Local plugin 0.9.2 table for sub-store catalog sync, a feature that is OFF here. Columns are a scope key, the sub-store referrer, a link code, product and variant ids, prices in minor units, a state and a reason code; no customer, order, cart, session or staff column. Subject discovery is not needed for its schema and not implemented",
  disclose: "Not part of a customer export: it holds catalogue sync state only, no shopper data",
  erase: "Retain unchanged; nothing in it identifies a customer. The plugin can rebuild it from the next catalog sync",
  writers: "Only the plugin's sub-store catalog sync (lib/catalog-ledger, catalog-ledger-store) through its own SQL pool; it does not run while sub-stores are off. Generated module guards do not cover this writer",
  finance: "A record of sync decisions, never an input to a sale; no money, balances, refunds or stock quantities are changed",
  defer: "Review again if a later plugin release adds a customer, order or free-text column. Automatic deletion stays locked OFF as for every plugin table",
}

// Plugin 0.9.4 (lane plugin-094) adds order-copy adoption: one table made by raw SQL (Migration20261208000200) plus
// columns on the two mirror tables above (Migrations 20261208000100, 200 and 300). The approved table holds the order
// pairs a sub-store owner approved (native order id, main store order id, origin, referrer, approver id, a buyer flag and
// the rule that matched); never an email or a hash of one.
export const PLUGIN_094_MODEL_COLUMNS: Record<string, string[]> = {
  octocart_mirror_approved: [],
}
Object.assign(PLUGIN_MODEL_COLUMNS, PLUGIN_094_MODEL_COLUMNS)
for (const table of Object.keys(PLUGIN_094_MODEL_COLUMNS)) DATA_INVENTORY[`plugin.${table}`] = {
  find: "Local plugin 0.9.4 table for adopting older order copies on a sub-store, a feature that is OFF here. Rows name a native order id, a main store order id, an origin, a referrer, the approving admin id, a buyer flag (same, different or unknown) and the rule that matched; no email, phone, address or card. Subject discovery is not built: an order id is the only link to a person",
  disclose: "Not part of a customer export until subject discovery exists; it holds order id pairs and an approving staff id, no shopper contact data",
  erase: "Retain unchanged; the pairs are the owner's record of what was approved. Automatic deletion stays locked OFF as for every plugin table",
  writers: "Only the plugin's sub-store order adoption (substore-mirror-adoption, mirror-store) through its own SQL pool, after an owner confirms a preview; it never runs while order copies are off. Generated module guards do not cover this writer",
  finance: "A record of owner consent, never an input to a sale; no money, balances, refunds or stock are changed by it",
  defer: "Review before order adoption is switched on, and again if a later release adds an email, phone or free-text column",
}

// Plugin 0.9.6 (lane plugin-096) adds the sub-store product change list: one table made by raw SQL (Migration20261209000100).
// One row per changed product id that waits to be named to a main store: ids, counters and times only.
export const PLUGIN_096_MODEL_COLUMNS: Record<string, string[]> = {
  octocart_catalog_outbox: [],
}
Object.assign(PLUGIN_MODEL_COLUMNS, PLUGIN_096_MODEL_COLUMNS)
for (const table of Object.keys(PLUGIN_096_MODEL_COLUMNS)) DATA_INVENTORY[`plugin.${table}`] = {
  find: "Local plugin 0.9.6 table for telling a main store which products changed, a feature that is OFF here. Columns are a scope key, a product id, a revision and an attempt counter and times; no customer, order, cart, session or staff column. Subject discovery is not needed for its schema and not implemented",
  disclose: "Not part of a customer export: it holds product ids that wait to be sent, no shopper data",
  erase: "Retain unchanged; nothing in it identifies a customer. The plugin deletes a row once the main store has it",
  writers: "Only the plugin's product change listener and its sender job (lib/catalog-outbox, catalog-outbox-store) through its own SQL pool; neither writes while this store is not a sub-store with that switch on. Generated module guards do not cover this writer",
  finance: "A list of product ids to look at again, never an input to a sale; no money, balances, refunds or stock are changed by it",
  defer: "Review again if a later plugin release adds a customer, order or free-text column. Automatic deletion stays locked OFF as for every plugin table",
}

// Physical join tables and stores not exported by the installed DML model registry.
const schemaTreatments: Record<string, string> = {
  application_method_buy_rules: "manual_operations",
  application_method_target_rules: "manual_operations",
  payment_collection_payment_providers: "module_links",
  product_category_product: "manual_operations",
  product_tags: "manual_operations",
  product_variant_option: "manual_operations",
  promotion_promotion_rule: "manual_operations",
  search_pg_product_v1: "derived_storage",
  search_postgres_index: "derived_storage",
  staff_owner_guard: "manual_staff",
  staff_role_alert: "manual_staff",
  staff_role_alert_attempt: "manual_staff",
  staff_pending_account: "manual_staff",
}
for (const [table, section] of Object.entries(schemaTreatments)) DATA_INVENTORY[`schema.${table}`] = { ...treatments[section] }
for (const table of ["link_module_migrations", "mikro_orm_migrations", "script_migrations"]) DATA_INVENTORY[`schema.${table}`] = {
  find: "Explicit infrastructure exclusion: migration names, descriptors and execution timestamps; no subject records",
  disclose: "Exclude infrastructure migration bookkeeping from automatic personal-data disclosure",
  erase: "Keep migration history because it establishes applied schema and bootstrap state; no customer erasure",
  writers: "Migration runners only; any personal column or payload requires a new schema and treatment review",
  finance: "Keep applied schema history so financial tables and migrations remain consistent",
  defer: "Any change to the reviewed columns requires classification before the schema gate passes",
}

for (const table of ["friend_code", "friend_visit", "friend_reward", "friend_setting"]) {
  DATA_INVENTORY["custom." + table] = {
    find: "Review both sides by loyalty account id, code and hashed visit receipt. Shared settings contain no shopper data.",
    disclose: "Manual review of own activity only. Exclude the other account, order, code, receipt and refusal reasons.",
    erase: "Delete code and visits on account detachment. Close pending claims and retain only financial links through anonymous parents.",
    writers: "Loyalty transaction, account detachment trigger and sender mail suppression check",
    finance: financial,
    defer: policy,
  }
}

export function inventoryMarkdown(): string {
  const lines = [
    "# Data request table inventory",
    "",
    "This is the single reviewed inventory for custom and installed core module model definitions, including staff, operational and derived stores. Module/model keys identify the owning table definition. Core SQL names use snake case; custom keys use their declared SQL table name. The two workflow implementations share one logical execution table. Links are id-only relationship definitions. Claim/exchange collection definitions are not exported by the installed core link registry. If registered in a future version, their separate financial inventory must be implemented before automatic actions are enabled.",
    "",
    "The coverage regression discovers every bundled/configured plugin model and runtime SQL table, installed model and custom model column, and every discovered database table and column against a committed schema-only snapshot, requires all six treatment cells, and compares this whole document with the executable inventory. An unlisted module/table/column or changed selector fails the gate. Classification as manual does not mean a table cannot hold personal data.",
    "",
    "Required separate live-schema gate after provisioning and migrating the assigned lane database: `cd apps/backend && npm run test:integration:data-requests`. It reads schema metadata only. The normal unit gate uses the committed schema fixture and code model registries, never a database or dotenv files. Both gates must pass before landing schema or data-request inventory changes.",
    "",
    "All automatic inventory includes soft-deleted rows and every page. Exact profile email does not prove ownership of another account. Aliases include every linked emailpass entity_id, provider metadata email and email verification address. Different aliases are inventoried for notification counts but block erasure; other alias-only records and secure disclosure require separately approved identity review. A generic case reference is not alias approval. No alias override exists.",
    "",
    "Staff-only records, unattributed free-text/file copies, derived storage, provider records and offline archives require a separate reviewed response. Local plugin records are separate database copies, not external-provider exclusions. The customer tool alone does not certify a complete response for those copies. Their retained content is never silently declared anonymous. Staff-subject access/deletion and legal retention decisions stay parked. See owner-decisions DR1-DR12. No retention period or dispute-evidence exception is chosen here.",
    "",
    "Staff state: Admin > Data requests shows each deletion blocker in Resolve before deletion and disables deletion for blocked previews. Pending/requested/unknown changes, open/partial returns, uncanceled claims/exchanges, delivery records, unresolved payment/rewards/reservations, unsettled own affiliate liabilities, retained payout method text and aliases are independent gates. Refund and dispute evidence is never resolved merely by parent-order status.",
    "",
    "| Table definition | Find subject rows and aliases | Export and redact | Erasure and retention | Writers and tombstones | Payable or reconcilable afterwards | Block or defer |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ]
  for (const [table, row] of Object.entries(DATA_INVENTORY).sort(([a], [b]) => a.localeCompare(b))) lines.push(`| ${table} | ${row.find} | ${row.disclose} | ${row.erase} | ${row.writers} | ${row.finance} | ${row.defer} |`)
  return lines.join("\n") + "\n"
}
