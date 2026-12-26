const fs = require("node:fs")
const path = require("node:path")
const net = require("node:net")
const { spawn } = require("node:child_process")
const { databaseChildEnvironment } = require("./database.cjs")
const { parse } = require("dotenv")
const { checkEnvironment, backendUrl, storefrontUrl, artifacts } = require("./safety.cjs")

const root = path.resolve(__dirname, "../../..")
const args = process.argv.slice(2)
const children = []
const load = (file) => fs.existsSync(file) ? parse(fs.readFileSync(file)) : {}

async function vacant(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", () => reject(new Error("E2E lane port is already occupied; stop the lane's own service before running")))
    server.listen(port, "127.0.0.1", () => server.close(resolve))
  })
}

function start(command, commandArgs, env, quiet = false) {
  if (command === "lane-dev" && commandArgs[0] === "backend") env = databaseChildEnvironment(env)
  const child = spawn(command, commandArgs, { cwd: root, env, detached: true, stdio: quiet ? "ignore" : "inherit" })
  child.on("error", () => {})
  children.push(child)
  return child
}

async function stop() {
  for (const child of children.reverse()) {
    if (!child.pid) continue
    try { process.kill(-child.pid, "SIGTERM") } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1500))
    try { process.kill(-child.pid, "SIGKILL") } catch {}
  }
}

async function ready(url, child) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode) throw new Error("E2E service exited before readiness; startup output is suppressed to protect credentials")
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "error" })
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error("E2E lane service did not become ready")
}

async function main() {
  if (args.some((arg) => !["--list"].includes(arg) && !/^--(?:project|grep)=/.test(arg))) {
    throw new Error("E2E accepts --list, --project=<project> and --grep=<pattern>; worker/retry overrides are refused")
  }
  if (args.includes("--list")) {
    const cli = require.resolve("@playwright/test/cli")
    const child = start(process.execPath, [cli, "test", "-c", path.join(__dirname, "playwright.config.ts"), ...args], process.env)
    process.exitCode = await new Promise((resolve) => child.once("exit", (code) => resolve(code ?? 1)))
    return
  }
  const backendEnv = load(path.join(root, "apps/backend/.env"))
  // Next's development loader reads all four files. Inspect each source before merging:
  // a safe value in a higher-priority source must never hide an unsafe value in another.
  const storefrontSources = [".env.development.local", ".env.local", ".env.development", ".env"]
    .map((file) => load(path.join(root, "apps/storefront", file)))
  const storefrontEnv = Object.assign({}, ...storefrontSources.slice().reverse())
  const env = { ...backendEnv, ...storefrontEnv, ...process.env }
  for (const source of [backendEnv, ...storefrontSources, process.env]) {
    checkEnvironment({ ...env, ...source })
  }
  checkEnvironment(env)
  const cli = require.resolve("@playwright/test/cli")
  await vacant(12030)
  await vacant(12031)
  fs.mkdirSync(artifacts, { recursive: true, mode: 0o700 })
  require("./no-egress.cjs")
  // Fixture recipients are nonfunctional and never written to an env file. No chain transaction is submitted.
  Object.assign(env, {
    NODE_ENV: "development",
    EMAIL_PROVIDER: "local",
    EMAIL_FROM: "checkout@example.com",
    EMAIL_REPLY_TO: "",
    EMAIL_POSTAL_ADDRESS: "",
    EMAIL_COMPLIANCE_FOOTER: "",
    CASHAPP_CASHTAG: "e2echeckoutfixture",
    CASHAPP_RECIPIENT_NAME: "Checkout fixture",
    CRYPTO_WALLET_POLYGON: "0x000000000000000000000000000000000000dEaD",
    ETHERSCAN_API_KEY: "e2e-not-a-key",
    ETHERSCAN_API_BASE_URL: `${backendUrl}/e2e-explorer-disabled`,
    BITCOIN_API_BASE_URL: `${backendUrl}/e2e-explorer-disabled`,
    MEDUSA_BACKEND_URL: backendUrl,
    NEXT_PUBLIC_MEDUSA_BACKEND_URL: backendUrl,
    NEXT_PUBLIC_BASE_URL: storefrontUrl,
    STOREFRONT_URL: storefrontUrl,
    STORE_CORS: storefrontUrl,
    AUTH_CORS: `${storefrontUrl},${backendUrl}`,
    ADMIN_CORS: backendUrl,
    PORT: "12030",
    HOST: "127.0.0.1",
    LANE_BACKEND_PORT: "12030",
    LANE_STOREFRONT_PORT: "12031",
    LANE_WORKTREE: root,
    NEXT_TELEMETRY_DISABLED: "1",
    MEDUSA_TELEMETRY_DISABLED: "1",
    TMPDIR: artifacts,
    NODE_OPTIONS: `--require ${path.join(__dirname, "no-egress.cjs")}`,
  })
  // A catalog-only check and backup happen before either service can modify data.
  const bridge = require("./bridge-client.cjs")
  const fixture = new bridge.Bridge(root, env)
  try {
    await fixture.call("preflight")
  } finally {
    await fixture.close()
  }
  const backend = start("lane-dev", ["backend"], env, true)
  await ready(`${backendUrl}/health`, backend)
  const storefront = start("lane-dev", ["storefront"], env, true)
  await ready(`${storefrontUrl}/us`, storefront)
  // The development server builds a page on its first visit and then reloads whichever page is open, which would interrupt
  // a test. So every page the tests open is built before the first one starts.
  for (const page of ["store", "account", "deals", "cart", "checkout", "order/none/confirmed"]) {
    await fetch(`${storefrontUrl}/us/${page}`, { signal: AbortSignal.timeout(120_000), redirect: "manual" }).catch(() => {})
  }
  const child = start(process.execPath, [cli, "test", "-c", path.join(__dirname, "playwright.config.ts"), ...args], env)
  process.exitCode = await new Promise((resolve) => child.once("exit", (code) => resolve(code ?? 1)))
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    await stop()
    process.exit(1)
  })
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
}).finally(stop)
