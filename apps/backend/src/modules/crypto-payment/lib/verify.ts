import { ChainId, CHAINS, ERC20_TRANSFER_TOPIC, TokenSpec } from "./chains"
import { CryptoConfig } from "./config"
import { normalizeAddress } from "./validation"

type FetchFn = typeof fetch

const REQUEST_TIMEOUT_MS = 8_000

export type RejectCode =
  | "tx_failed"
  | "wrong_recipient"
  | "amount_mismatch"
  | "before_quote"
  | "after_expiry"

export type TxVerification =
  /** The explorer has no (mined) record of the transaction yet. */
  | { state: "not_found" }
  | { state: "rejected"; code: RejectCode; message: string }
  | {
      state: "pending" | "confirmed"
      confirmations: number
      required: number
      received: bigint
      /** Block timestamp in ms, or null while not mined (Bitcoin mempool). */
      blockTime: number | null
    }

/** The explorer could not be reached or answered with an error. Retryable. */
export class ExplorerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ExplorerError"
  }
}

export type VerifyInput = {
  config: CryptoConfig
  chain: ChainId
  token: TokenSpec
  /** Canonical hash (see normalizeTxHash). */
  txHash: string
  /** The receiving address the customer was told to pay. */
  address: string
  /** Exact amount quoted, in the token's smallest unit. Must match exactly. */
  expectedUnits: bigint
  /**
   * Block-time bounds (ms): the transaction must be mined within them. Judged
   * by the block timestamp, never by the time of the check.
   */
  window?: { notBefore: number; notAfter: number }
  requiredConfirmations: number
  fetchFn?: FetchFn
  /** Current time (ms), only used to give up on unmined Bitcoin transactions. */
  now?: number
}

const reject = (code: RejectCode, message: string): TxVerification => ({
  state: "rejected",
  code,
  message,
})

function checkAmount(received: bigint, expected: bigint, symbol: string): TxVerification | null {
  if (received === BigInt(0)) {
    return reject("wrong_recipient", `The transaction did not send ${symbol} to the payment address.`)
  }
  if (received !== expected) {
    return reject(
      "amount_mismatch",
      "The amount sent does not exactly match this order's quoted amount, so it cannot be matched " +
        "automatically. Contact support with your transaction hash."
    )
  }
  return null
}

function checkBlockTime(blockTime: number, window: VerifyInput["window"]): TxVerification | null {
  if (!window) {
    return null
  }
  if (blockTime < window.notBefore) {
    return reject(
      "before_quote",
      "This transaction was made before this payment was quoted, so it cannot pay for this order."
    )
  }
  if (blockTime > window.notAfter) {
    return reject(
      "after_expiry",
      "This transaction was mined after the payment quote expired. Contact support with your transaction hash."
    )
  }
  return null
}

const hexToBigInt = (value: unknown): bigint => {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]*$/.test(value) || value === "0x") {
    return BigInt(0)
  }
  return BigInt(value)
}

async function getJson(fetchFn: FetchFn, url: string): Promise<unknown> {
  let response: Response
  try {
    response = await fetchFn(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new ExplorerError(`Explorer request failed: ${(error as Error).message}`)
  }
  if (!response.ok) {
    throw new ExplorerError(`Explorer returned HTTP ${response.status}`)
  }
  try {
    return await response.json()
  } catch {
    throw new ExplorerError("Explorer returned an invalid response")
  }
}

type ProxyBody = {
  status?: string
  message?: string
  result?: unknown
  error?: { message?: string }
}

/** Etherscan v2 `module=proxy` JSON-RPC passthrough. */
async function etherscanProxy(
  config: CryptoConfig,
  fetchFn: FetchFn,
  evmChainId: number,
  action: string,
  extra: Record<string, string> = {}
): Promise<unknown> {
  const url = new URL(config.explorerApiBase)
  url.searchParams.set("chainid", String(evmChainId))
  url.searchParams.set("module", "proxy")
  url.searchParams.set("action", action)
  for (const [key, value] of Object.entries(extra)) {
    url.searchParams.set(key, value)
  }
  url.searchParams.set("apikey", config.explorerApiKey ?? "")
  const body = (await getJson(fetchFn, url.toString())) as ProxyBody
  // Etherscan reports API-level failures (bad key, rate limit) as status "0".
  if (body.status === "0" || body.error) {
    throw new ExplorerError(
      `Explorer error: ${body.error?.message ?? body.message ?? "unknown"}`
    )
  }
  return body.result ?? null
}

type EvmReceipt = {
  status?: string
  blockNumber?: string | null
  logs?: Array<{ address?: string; topics?: string[]; data?: string }>
}

type EvmTransaction = {
  to?: string | null
  value?: string
}

type EvmBlock = { timestamp?: string }

const topicToAddress = (topic: string): string => `0x${topic.slice(-40)}`.toLowerCase()

async function verifyEvm(input: VerifyInput, fetchFn: FetchFn): Promise<TxVerification> {
  const { config, chain, token, txHash, address, expectedUnits, requiredConfirmations } = input
  const evmChainId = CHAINS[chain].evmChainId as number
  const recipient = normalizeAddress(chain, address)

  const [receiptRaw, latestRaw, txRaw] = await Promise.all([
    etherscanProxy(config, fetchFn, evmChainId, "eth_getTransactionReceipt", { txhash: txHash }),
    etherscanProxy(config, fetchFn, evmChainId, "eth_blockNumber"),
    token.kind === "native"
      ? etherscanProxy(config, fetchFn, evmChainId, "eth_getTransactionByHash", { txhash: txHash })
      : Promise.resolve(null),
  ])

  const receipt = receiptRaw as EvmReceipt | null
  if (!receipt || typeof receipt !== "object" || !receipt.blockNumber) {
    return { state: "not_found" }
  }
  if (receipt.status !== "0x1") {
    return {
      state: "rejected",
      code: "tx_failed",
      message: "The transaction failed or was reverted on-chain.",
    }
  }

  let received = BigInt(0)
  if (token.kind === "native") {
    const tx = txRaw as EvmTransaction | null
    if (!tx || typeof tx !== "object") {
      return { state: "not_found" }
    }
    if (tx.to && normalizeAddress(chain, tx.to) === recipient) {
      received = hexToBigInt(tx.value)
    }
  } else {
    const contract = (token.contract ?? "").toLowerCase()
    for (const log of receipt.logs ?? []) {
      const topics = log.topics ?? []
      if (
        log.address?.toLowerCase() === contract &&
        topics.length === 3 &&
        topics[0]?.toLowerCase() === ERC20_TRANSFER_TOPIC &&
        topicToAddress(topics[2]) === recipient
      ) {
        received += hexToBigInt(log.data)
      }
    }
  }

  if (received === BigInt(0) && token.kind === "native") {
    // Only top-level transfers are visible: native coins forwarded by a
    // contract (smart-contract wallets, exchange batch payouts) show up as
    // internal transactions and are not credited automatically.
    return reject(
      "wrong_recipient",
      `The transaction did not send ${token.symbol} directly to the payment address. Payments from ` +
        "smart-contract wallets or exchange batch payouts cannot be detected: send from a regular " +
        "wallet, or contact support with your transaction hash."
    )
  }
  const amountProblem = checkAmount(received, expectedUnits, token.symbol)
  if (amountProblem) {
    return amountProblem
  }

  const block = (await etherscanProxy(config, fetchFn, evmChainId, "eth_getBlockByNumber", {
    tag: receipt.blockNumber,
    boolean: "false",
  })) as EvmBlock | null
  if (!block || typeof block !== "object" || typeof block.timestamp !== "string") {
    throw new ExplorerError("Explorer returned no block for the transaction")
  }
  const blockTime = Number(hexToBigInt(block.timestamp)) * 1000
  const timeProblem = checkBlockTime(blockTime, input.window)
  if (timeProblem) {
    return timeProblem
  }

  const latest = hexToBigInt(latestRaw)
  const blockNumber = hexToBigInt(receipt.blockNumber)
  const confirmations = latest >= blockNumber ? Number(latest - blockNumber) + 1 : 0
  return {
    state: confirmations >= requiredConfirmations ? "confirmed" : "pending",
    confirmations,
    required: requiredConfirmations,
    received,
    blockTime,
  }
}

type MempoolTx = {
  status?: { confirmed?: boolean; block_height?: number; block_time?: number }
  vout?: Array<{ scriptpubkey_address?: string; value?: number }>
}

async function verifyBitcoin(input: VerifyInput, fetchFn: FetchFn): Promise<TxVerification> {
  const { config, txHash, address, expectedUnits, requiredConfirmations } = input
  const base = config.bitcoinApiBase

  let txResponse: Response
  try {
    txResponse = await fetchFn(`${base}/tx/${txHash}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new ExplorerError(`Explorer request failed: ${(error as Error).message}`)
  }
  if (txResponse.status === 404) {
    return { state: "not_found" }
  }
  if (!txResponse.ok) {
    throw new ExplorerError(`Explorer returned HTTP ${txResponse.status}`)
  }
  const tx = (await txResponse.json()) as MempoolTx

  const recipient = normalizeAddress("bitcoin", address)
  let received = BigInt(0)
  for (const output of tx.vout ?? []) {
    if (
      output.scriptpubkey_address &&
      typeof output.value === "number" &&
      normalizeAddress("bitcoin", output.scriptpubkey_address) === recipient
    ) {
      received += BigInt(output.value)
    }
  }
  const amountProblem = checkAmount(received, expectedUnits, "BTC")
  if (amountProblem) {
    return amountProblem
  }

  let confirmations = 0
  let blockTime: number | null = null
  if (tx.status?.confirmed && typeof tx.status.block_height === "number") {
    if (typeof tx.status.block_time !== "number") {
      throw new ExplorerError("Explorer returned no block time for the transaction")
    }
    blockTime = tx.status.block_time * 1000
    const timeProblem = checkBlockTime(blockTime, input.window)
    if (timeProblem) {
      return timeProblem
    }
    const tipRaw = await getText(fetchFn, `${base}/blocks/tip/height`)
    const tip = Number.parseInt(tipRaw, 10)
    if (!Number.isInteger(tip)) {
      throw new ExplorerError("Explorer returned an invalid block height")
    }
    confirmations = Math.max(0, tip - tx.status.block_height + 1)
  } else if (input.window && (input.now ?? Date.now()) > input.window.notAfter) {
    // Still unmined after the window closed: whatever block it lands in will be too late.
    return reject(
      "after_expiry",
      "This transaction was not mined before the payment quote expired. Contact support with your transaction hash."
    )
  }
  return {
    state: confirmations >= requiredConfirmations ? "confirmed" : "pending",
    confirmations,
    required: requiredConfirmations,
    received,
    blockTime,
  }
}

async function getText(fetchFn: FetchFn, url: string): Promise<string> {
  let response: Response
  try {
    response = await fetchFn(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (error) {
    throw new ExplorerError(`Explorer request failed: ${(error as Error).message}`)
  }
  if (!response.ok) {
    throw new ExplorerError(`Explorer returned HTTP ${response.status}`)
  }
  return (await response.text()).trim()
}

/**
 * Verifies a payment on-chain, server-side. Checks, in order: the transaction
 * exists and succeeded, it paid the exact receiving address in the expected
 * asset (for tokens: a Transfer log emitted by the real token contract), the
 * amount equals the quote exactly (the per-quote dust makes it unique), the
 * block time falls inside the quote's window, and enough blocks have been
 * mined on top.
 */
export async function verifyTransaction(input: VerifyInput): Promise<TxVerification> {
  const fetchFn = input.fetchFn ?? fetch
  return CHAINS[input.chain].family === "bitcoin"
    ? verifyBitcoin(input, fetchFn)
    : verifyEvm(input, fetchFn)
}
