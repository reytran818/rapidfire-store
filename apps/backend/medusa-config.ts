import {
  loadEnv,
  defineConfig,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils"
// email lane: picks the notification provider from EMAIL_PROVIDER and refuses to start in production without one
import { buildNotificationModule } from "./src/lib/email/config"
// file lane: picks the File module provider from FILE_PROVIDER (s3 = Cloudflare R2, local = server disk)
// and refuses to start in production with uploads that would be wiped by `medusa build`
import { buildFileModule } from "./src/lib/file/config"
// social sign-in lane: Google (official provider) and Apple (src/modules/auth-apple), each registered only
// when its env is complete; with neither, the default emailpass-only Auth module stays untouched
import { buildAuthMethodsPerActor, buildAuthModule } from "./src/lib/social-auth/config"

loadEnv(process.env.NODE_ENV || "development", process.cwd())

const redisUrl = process.env.REDIS_URL
const isProduction = process.env.NODE_ENV === "production"

// Redis-backed infrastructure modules are only enabled when REDIS_URL is set.
// Local development falls back to Medusa's in-memory implementations; the VPS
// must set REDIS_URL so events, workflows and locks survive restarts and work
// across PM2 cluster instances.
const redisModules = redisUrl
  ? [
      // Shared cache: the Auth module keeps the Google / Apple OAuth state and nonce here (single use,
      // 20 min). The in-memory default is per process, so with two PM2 workers the callback would land on a
      // worker that never saw the state about half the time.
      {
        resolve: "@medusajs/medusa/cache-redis",
        key: Modules.CACHE,
        options: { redisUrl },
      },
      {
        resolve: "@medusajs/medusa/event-bus-redis",
        key: Modules.EVENT_BUS,
        options: { redisUrl },
      },
      {
        resolve: "@medusajs/medusa/workflow-engine-redis",
        key: Modules.WORKFLOW_ENGINE,
        options: { redis: { redisUrl } },
      },
      {
        resolve: "@medusajs/medusa/locking",
        key: Modules.LOCKING,
        options: {
          providers: [
            {
              // Medusa's Redis lock, made safe for a caller that needs several keys (see the module).
              resolve: "./src/modules/ordered-locking",
              id: "locking-redis",
              is_default: true,
              // Milliseconds between two questions for a taken key. Every cart write of the shop waits for one shared key,
              // and Medusa's default of up to 1 s makes a busy minute three times as slow.
              options: { redisUrl, maximumRetryInterval: 50 },
            },
          ],
        },
      },
    ]
  : []

if (isProduction && !redisUrl) {
  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    "REDIS_URL is required when NODE_ENV=production"
  )
}

// OctoSwitch hosted card checkout (@octopay/medusa). The plugin refuses to boot
// without its credentials, so it is only registered once OCTOPAY_API_KEY is set.
const octopayPlugins = process.env.OCTOPAY_API_KEY
  ? [
      {
        resolve: "@octopay/medusa",
        options: {
          mode: process.env.OCTOPAY_MODE === "live" ? "live" : "sandbox",
          apiKey: process.env.OCTOPAY_API_KEY,
          merchantId: process.env.OCTOPAY_MERCHANT_ID,
          storefront: {
            origin: process.env.STOREFRONT_URL ?? "http://localhost:8000",
            returnPath: "/us/octopay/return",
          },
          backendUrl: process.env.MEDUSA_BACKEND_URL ?? "http://localhost:9100",
          cartOrigin: process.env.OCTOCART_API_ORIGIN,
          apiOrigin: process.env.OCTOPAY_API_ORIGIN,
          hostedOrigin: process.env.OCTOPAY_HOSTED_ORIGIN,
        },
      },
    ]
  : []

// Rapid Fire is a sub-store of the main store (owner, 2026-12-25): it takes no card itself and sends the cart to the main
// store's checkout (POST /store/forward-checkout, guarded by src/lib/octopay/forward-guard.ts). In this role the plugin knows no merchant
// and no key, so it replaces the set-up above. Off unless OCTOPAY_SUBSTORE is exactly "true"; an owner then joins the store to the main
// store on the admin's OctoSwitch page.
const substorePlugins = process.env.OCTOPAY_SUBSTORE === "true"
  ? [
      {
        resolve: "@octopay/medusa",
        options: {
          role: "sub-brand",
          ownerActorIds: (process.env.OCTOPAY_OWNER_USER_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean),
        },
      },
    ]
  : null

// null when no social provider is configured (dormant)
const socialAuthModule = buildAuthModule()
const authMethodsPerActor = buildAuthMethodsPerActor()

module.exports = defineConfig({
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    redisUrl,
    workerMode: process.env.MEDUSA_WORKER_MODE as
      | "shared"
      | "worker"
      | "server",
    http: {
      storeCors: process.env.STORE_CORS!,
      adminCors: process.env.ADMIN_CORS!,
      authCors: process.env.AUTH_CORS!,
      jwtSecret: process.env.JWT_SECRET,
      cookieSecret: process.env.COOKIE_SECRET,
      // Only set when a social provider is on: staff stay on emailpass, customers get the enabled providers.
      ...(authMethodsPerActor ? { authMethodsPerActor } : {}),
    },
  },
  admin: {
    disable: process.env.DISABLE_MEDUSA_ADMIN === "true",
    backendUrl: process.env.MEDUSA_BACKEND_URL,
  },
  modules: [
    { resolve: "./src/modules/strain" },
    // Dedicated durable catalog delivery, separate from commerce event workers. No owned tables.
    { resolve: "./src/modules/storefront-revalidation" },
    { resolve: "./src/modules/studio-photo" },
    { resolve: "./src/modules/loyalty" },
    { resolve: "./src/modules/smart-search" },
    { resolve: "./src/modules/recommendations" },
    // forecasting lane: restock forecast settings, nightly snapshots, weekly brief, search demand.
    { resolve: "./src/modules/forecasting" },
    { resolve: "./src/modules/delivery" },
    // crypto lane: used-transaction ledger and the "crypto" payment provider.
    // Medusa always keeps its default system provider alongside providers added here.
    { resolve: "./src/modules/crypto-payment/ledger" },
    // cashapp lane: reference registry + staff audit trail for the manual Cash App rail.
    { resolve: "./src/modules/cashapp-payment/ledger" },
    // listing lane: AI listing assistant generation log (photos -> draft listing).
    { resolve: "./src/modules/listing-assistant" },
    // visitor lane: first-party visitor tracking (visitors, events, daily stats). Off unless TRACKING_ENABLED=true.
    { resolve: "./src/modules/visitor-tracking" },
    // affiliate lane: referral program (affiliates, codes, cart attribution, referrals, commission ledger, payouts).
    { resolve: "./src/modules/affiliate" },
    // deals lane: "Deals & fees" settings (first-order shipping, crypto discount, Cash App fee, promotion caps) and mix-and-match deals.
    { resolve: "./src/modules/deals" },
    // content lane: verified-purchase product reviews (moderation queue) and staff-curated home-page testimonials.
    { resolve: "./src/modules/review" },
    // email lane: marketing preferences, suppression list, abandoned-cart reminder state, lifecycle settings.
    { resolve: "./src/modules/email-lifecycle" },
    // staff lane: role assignments, append-only activity log, staff-only notes and flags.
    { resolve: "./src/modules/staff" },
    // compliance dates: staff-only sales tax filing and licence deadlines.
    { resolve: "./src/modules/compliance" },
    // shop settings: the one typed list of business settings staff change in Admin > Shop settings.
    { resolve: "./src/modules/shop-settings" },
    // catalog data lane: weekly catalog health snapshots (counts only), for the report's trend.
    { resolve: "./src/modules/catalog-health" },
    // inventory lane: append-only stock movement ledger and restock-file imports.
    { resolve: "./src/modules/inventory-ledger" },
    // cost lane: staff-only receipt costs, weighted averages, packaging materials, delivery and running costs, profit snapshots.
    { resolve: "./src/modules/costing" },
    // shipping accounts lane: carrier accounts and which orders and customers used each one (staff only).
    { resolve: "./src/modules/shipping-account" },
    {
      resolve: "@medusajs/medusa/payment",
      options: {
        providers: [
          {
            resolve: "./src/modules/crypto-payment",
            id: "default",
            options: {},
          },
          // cashapp lane: manual, staff-verified Cash App (pp_cashapp_default).
          // Refuses to start payments until CASHAPP_CASHTAG is set.
          {
            resolve: "./src/modules/cashapp-payment",
            id: "default",
            options: {},
          },
        ],
      },
    },
    // email lane: notification module. EMAIL_PROVIDER = local | resend | sendgrid | none
    // (unset = local outside production, startup error in production).
    buildNotificationModule(),
    // file lane: File module. FILE_PROVIDER = s3 | local (unset = local outside production, startup error
    // in production). Without this the default local provider writes to ./static inside .medusa/server,
    // which `medusa build` deletes on every deploy.
    buildFileModule(),
    ...(socialAuthModule ? [socialAuthModule] : []),
    ...redisModules,
  ],
  plugins: substorePlugins ?? octopayPlugins,
})
