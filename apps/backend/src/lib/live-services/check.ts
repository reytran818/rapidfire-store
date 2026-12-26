import { resolveEmailProvider, resolveProviderCredentials } from "../email/config"
import { resolveFileModuleConfig } from "../file/config"
import { loadCashAppConfig } from "../../modules/cashapp-payment/lib/config"
import { loadCryptoConfig } from "../../modules/crypto-payment/lib/config"

// The logic behind `npx medusa exec ./src/scripts/check-live-services.ts`. Every outside call goes through a
// client handed in by the caller, so the unit tests run with doubles and never touch a network, a bucket or a
// mailbox. Nothing here moves money, and no message ever contains a secret value.

export type ServiceStatus = "ok" | "not_configured" | "failing" | "skipped"

export type ServiceReport = { service: string; status: ServiceStatus; detail: string }

export type FileStore = {
  /** Stores one small object and returns its id (used to read and delete it) and public URL. */
  put(name: string, content: string): Promise<{ id: string; url?: string }>
  /** Returns the object's content, or null when it cannot be found. */
  get(id: string): Promise<string | null>
  remove(id: string): Promise<void>
}

export type TestEmailResult = { status: "sent" } | { status: "skipped" | "failed"; reason: string }

export type LiveCheckDeps = {
  env: Record<string, string | undefined>
  /** `-- --send`: allow exactly one email, to EMAIL_DEV_ALLOWLIST. */
  send: boolean
  /** `-- --write`: allow the file-storage check to put, read back and delete one tiny private object. */
  write: boolean
  fetchFn: typeof fetch
  /** Connects to the given URL, sends PING and returns the reply. */
  redisPing?: (url: string) => Promise<string>
  fileStore?: FileStore
  sendTestEmail?: (to: string) => Promise<TestEmailResult>
}

/**
 * Two public mainnet transactions, looked up read-only. Both are among the best known on their chains
 * (Bitcoin's first pizza purchase, and the first transaction after Ethereum's genesis block), so any
 * mainnet explorer has them. Override with CHECK_BITCOIN_TX / CHECK_ETHEREUM_TX when a provider prunes them.
 */
export const KNOWN_BITCOIN_TX = "a1075db55d416d3ca199f55b6084e2115b9345e16c5cf302fc80e9d5fbf5d48d"
export const KNOWN_ETHEREUM_TX = "0x5c504ed432cb51138bcf09aa5e8a410dd4a1e204ef84bfed1be16dfba1b22060"

const REQUEST_TIMEOUT_MS = 10_000
const SECRET_NAME = /(KEY|SECRET|TOKEN|PASSWORD|PRIVATE|CREDENTIAL|REDIS_URL|DATABASE_URL)/i
const MIN_SECRET_LENGTH = 6

const clean = (value: string | undefined): string => (value ?? "").trim()

/** Removes every secret-looking env value, and any user:password@ inside a URL, from a message. */
export function redactSecrets(text: string, env: Record<string, string | undefined>): string {
  const secrets = Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && clean(value).length >= MIN_SECRET_LENGTH)
    .map(([, value]) => clean(value))
    .sort((a, b) => b.length - a.length)
  let out = text
  for (const secret of secrets) out = out.split(secret).join("[hidden]")
  return out.replace(/\/\/[^\s/@]+@/g, "//[hidden]@")
}

function reasonOf(error: unknown, env: LiveCheckDeps["env"]): string {
  const message = error instanceof Error ? error.message : String(error)
  return redactSecrets(message.replace(/\s+/g, " ").trim().slice(0, 300), env)
}

function report(service: string, status: ServiceStatus, detail: string): ServiceReport {
  return { service, status, detail }
}

// ---- email -------------------------------------------------------------------------------------------------

/** The first FULL address on EMAIL_DEV_ALLOWLIST ("@domain" entries are not addresses). */
function firstAllowlistedAddress(env: LiveCheckDeps["env"]): string | null {
  const entries = clean(env.EMAIL_DEV_ALLOWLIST)
    .split(/[,;\s]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
  return entries.find((entry) => !entry.startsWith("@") && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry)) ?? null
}

async function checkEmail(deps: LiveCheckDeps): Promise<ServiceReport> {
  const name = "email provider"
  const { env } = deps
  const provider = resolveEmailProvider(env)
  if (provider === "none") return report(name, "not_configured", "EMAIL_PROVIDER=none: email is switched off on purpose")
  if (provider === "local") {
    return report(name, "not_configured", "no email provider chosen: messages are only written to the server log")
  }
  resolveProviderCredentials(provider, env)
  if (!deps.send) {
    return report(
      name,
      "skipped",
      `${provider} is configured (key and sender present) but nothing was sent; run with -- --send to send one message to EMAIL_DEV_ALLOWLIST`
    )
  }
  const to = firstAllowlistedAddress(env)
  if (!to) {
    return report(name, "failing", "EMAIL_DEV_ALLOWLIST has no full address, so no test message can be sent safely")
  }
  if (!deps.sendTestEmail) return report(name, "failing", "no email sender was supplied")
  const result = await deps.sendTestEmail(to)
  if (result.status === "sent") return report(name, "ok", `${provider} accepted one message for the first EMAIL_DEV_ALLOWLIST address`)
  return report(name, "failing", `${provider} did not send the test message: ${redactSecrets(result.reason, env)}`)
}

// ---- file storage ------------------------------------------------------------------------------------------

async function checkFileStorage(deps: LiveCheckDeps): Promise<ServiceReport> {
  const name = "file storage"
  const { env } = deps
  // Validates the settings exactly as medusa-config.ts does (production refuses a missing provider).
  const config = resolveFileModuleConfig(env, process.cwd(), false)
  if (!deps.write) {
    return report(
      name,
      "skipped",
      `${config.provider} settings are valid but nothing was written; run with -- --write to store, read back and delete one tiny private test object`
    )
  }
  if (!deps.fileStore) return report(name, "skipped", `${config.provider} is configured but no storage client was supplied`)

  const marker = `live-check-${Date.now().toString(36)}`
  const content = `rapidfire live check ${marker}`
  let id: string
  try {
    id = (await deps.fileStore.put(`${marker}.txt`, content)).id
  } catch (error) {
    return report(name, "failing", `${config.provider} refused the test upload: ${reasonOf(error, env)}`)
  }

  let problem: string | null = null
  try {
    const back = await deps.fileStore.get(id)
    if (back !== content) problem = "the test object could not be read back unchanged"
  } catch (error) {
    problem = `reading the test object back failed: ${reasonOf(error, env)}`
  }
  try {
    await deps.fileStore.remove(id)
  } catch (error) {
    const left = `the test object was left behind (id ${id}) because deleting it failed: ${reasonOf(error, env)}`
    problem = problem ? `${problem}; ${left}` : left
  }
  return problem
    ? report(name, "failing", `${config.provider}: ${problem}`)
    : report(name, "ok", `${config.provider} stored, returned and deleted one tiny test object`)
}

// ---- redis -------------------------------------------------------------------------------------------------

async function checkRedis(deps: LiveCheckDeps): Promise<ServiceReport> {
  const name = "redis"
  const url = clean(deps.env.REDIS_URL)
  if (!url) {
    if (deps.env.NODE_ENV === "production") return report(name, "failing", "REDIS_URL is not set, and production refuses to start without it")
    return report(name, "not_configured", "REDIS_URL is not set: in-memory fallbacks are used (fine for development only)")
  }
  if (!deps.redisPing) return report(name, "skipped", "REDIS_URL is set but no Redis client was supplied")
  const reply = await deps.redisPing(url)
  return reply === "PONG"
    ? report(name, "ok", "the server answered PING")
    : report(name, "failing", `unexpected reply to PING: ${redactSecrets(String(reply).slice(0, 60), deps.env)}`)
}

// ---- crypto explorers --------------------------------------------------------------------------------------

async function checkBitcoinExplorer(deps: LiveCheckDeps): Promise<ServiceReport> {
  const name = "crypto explorer: bitcoin"
  const config = loadCryptoConfig(deps.env)
  const raw = clean(deps.env.CRYPTO_WALLET_BITCOIN)
  if (!raw) return report(name, "not_configured", "CRYPTO_WALLET_BITCOIN is not set: Bitcoin payments are off")
  if (!config.wallets.bitcoin) {
    return report(name, "failing", "CRYPTO_WALLET_BITCOIN is set but is not a valid Bitcoin address, so the chain is disabled")
  }
  const txid = clean(deps.env.CHECK_BITCOIN_TX) || KNOWN_BITCOIN_TX
  const response = await deps.fetchFn(`${config.bitcoinApiBase}/tx/${txid}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) return report(name, "failing", `the explorer answered HTTP ${response.status} for a known mainnet transaction`)
  const body = (await response.json()) as { txid?: string }
  return body.txid === txid
    ? report(name, "ok", "the explorer returned the known mainnet transaction")
    : report(name, "failing", "the explorer answered, but not with the transaction that was asked for")
}

async function checkEthereumExplorer(deps: LiveCheckDeps): Promise<ServiceReport> {
  const name = "crypto explorer: ethereum"
  const config = loadCryptoConfig(deps.env)
  const key = clean(deps.env.ETHERSCAN_API_KEY)
  const evmWalletSet = Boolean(clean(deps.env.CRYPTO_WALLET_ETHEREUM) || clean(deps.env.CRYPTO_WALLET_POLYGON))
  if (!key) {
    return evmWalletSet
      ? report(name, "failing", "an Ethereum or Polygon wallet is set but ETHERSCAN_API_KEY is not, so EVM payments cannot be verified")
      : report(name, "not_configured", "ETHERSCAN_API_KEY is not set: Ethereum and Polygon payments are off")
  }
  const txhash = clean(deps.env.CHECK_ETHEREUM_TX) || KNOWN_ETHEREUM_TX
  const url = new URL(config.explorerApiBase)
  url.searchParams.set("chainid", "1")
  url.searchParams.set("module", "proxy")
  url.searchParams.set("action", "eth_getTransactionByHash")
  url.searchParams.set("txhash", txhash)
  url.searchParams.set("apikey", key)
  const response = await deps.fetchFn(url.toString(), { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  if (!response.ok) return report(name, "failing", `the explorer answered HTTP ${response.status}`)
  const body = (await response.json()) as { status?: string; message?: string; result?: unknown; error?: { message?: string } }
  if (body.status === "0" || body.error) {
    const why = body.error?.message ?? (typeof body.result === "string" ? body.result : body.message) ?? "unknown error"
    return report(name, "failing", `the explorer refused the request: ${redactSecrets(String(why), deps.env)}`)
  }
  const hash = (body.result as { hash?: string } | null)?.hash
  if (!hash) return report(name, "failing", "the explorer does not know a well-known mainnet transaction")
  return hash.toLowerCase() === txhash.toLowerCase()
    ? report(name, "ok", "the explorer returned the known mainnet transaction")
    : report(name, "failing", "the explorer answered, but not with the transaction that was asked for")
}

// ---- octoswitch and cash app -------------------------------------------------------------------------------

function checkOctoSwitch(deps: LiveCheckDeps): ServiceReport {
  const name = "octoswitch"
  if (deps.env.OCTOPAY_SUBSTORE === "true") {
    return report(name, "skipped", "this store is a sub-store: the admin's OctoSwitch page shows whether it is joined to the main store")
  }
  if (!clean(deps.env.OCTOPAY_API_KEY)) return report(name, "not_configured", "OCTOPAY_API_KEY is not set: card checkout is off")
  const mode = deps.env.OCTOPAY_MODE === "live" ? "live" : "sandbox"
  return report(
    name,
    "skipped",
    `an API key is set (mode: ${mode}); the plugin has no health call, so nothing was contacted. Check with a sandbox test order`
  )
}

function checkCashApp(deps: LiveCheckDeps): ServiceReport {
  const name = "cash app"
  const raw = clean(deps.env.CASHAPP_CASHTAG)
  if (!raw) return report(name, "not_configured", "CASHAPP_CASHTAG is not set: Cash App payments are off")
  return loadCashAppConfig(deps.env).cashtag
    ? report(name, "ok", "a valid cashtag is set (nothing is contacted: Cash App payments are confirmed by staff)")
    : report(name, "failing", "CASHAPP_CASHTAG is set but is not a valid cashtag")
}

// ---- runner ------------------------------------------------------------------------------------------------

/** Runs every check. One that throws becomes a failing report; the others still run. */
export async function runLiveServiceChecks(deps: LiveCheckDeps): Promise<ServiceReport[]> {
  const checks: Array<[string, () => Promise<ServiceReport> | ServiceReport]> = [
    ["email provider", () => checkEmail(deps)],
    ["file storage", () => checkFileStorage(deps)],
    ["redis", () => checkRedis(deps)],
    ["crypto explorer: bitcoin", () => checkBitcoinExplorer(deps)],
    ["crypto explorer: ethereum", () => checkEthereumExplorer(deps)],
    ["octoswitch", () => checkOctoSwitch(deps)],
    ["cash app", () => checkCashApp(deps)],
  ]
  const reports: ServiceReport[] = []
  for (const [service, run] of checks) {
    try {
      reports.push(await run())
    } catch (error) {
      reports.push(report(service, "failing", reasonOf(error, deps.env)))
    }
  }
  return reports
}

export const hasFailure = (reports: ServiceReport[]): boolean => reports.some((r) => r.status === "failing")

const LABELS: Record<ServiceStatus, string> = {
  ok: "OK",
  not_configured: "NOT CONFIGURED",
  failing: "FAILING",
  skipped: "SKIPPED",
}

export function formatReport(reports: ServiceReport[]): string {
  const width = Math.max(...reports.map((r) => r.service.length))
  const lines = reports.map((r) => `${LABELS[r.status].padEnd(15)} ${r.service.padEnd(width)}  ${r.detail}`)
  const count = (status: ServiceStatus) => reports.filter((r) => r.status === status).length
  lines.push(
    "",
    `${count("ok")} ok, ${count("not_configured")} not configured, ${count("failing")} failing, ${count("skipped")} skipped`
  )
  return lines.join("\n")
}
