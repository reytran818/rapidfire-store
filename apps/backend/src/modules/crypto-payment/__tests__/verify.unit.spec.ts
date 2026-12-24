import { ERC20_TRANSFER_TOPIC, getToken } from "../lib/chains"
import { loadCryptoConfig } from "../lib/config"
import { ExplorerError, verifyTransaction } from "../lib/verify"

const WALLET = "0x1111111111111111111111111111111111111111"
const OTHER = "0x2222222222222222222222222222222222222222"
const BTC_WALLET = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"
const HASH = "0x" + "ab".repeat(32)
const BTC_HASH = "cd".repeat(32)

const config = loadCryptoConfig({
  JWT_SECRET: "s",
  ETHERSCAN_API_KEY: "test-key",
  CRYPTO_WALLET_POLYGON: WALLET,
  CRYPTO_WALLET_BITCOIN: BTC_WALLET,
})

const usdc = getToken("polygon", "usdc")!
const pol = getToken("polygon", "pol")!
const btc = getToken("bitcoin", "btc")!

const pad = (addr: string) => "0x" + addr.replace("0x", "").toLowerCase().padStart(64, "0")
const hex = (n: number | bigint) => "0x" + BigInt(n).toString(16)

type Json = Record<string, unknown> | unknown[] | string | null

// Block 900 is mined at this time (seconds) unless a test says otherwise.
const BLOCK_TIME_S = 1_791_000_000
const BLOCK_TIME_MS = BLOCK_TIME_S * 1000

// Fake explorer: never touches the network.
function fakeFetch(handlers: {
  receipt?: Json
  tx?: Json
  latest?: number
  blockTime?: number
  failWith?: { status: number } | { body: Json }
  btc?: { status: number; body?: Json; tip?: string }
}) {
  const calls: string[] = []
  const fn = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    calls.push(url)
    if (url.includes("mempool.test")) {
      if (url.endsWith("/blocks/tip/height")) {
        return new Response(handlers.btc?.tip ?? "100", { status: 200 })
      }
      return new Response(JSON.stringify(handlers.btc?.body ?? {}), { status: handlers.btc?.status ?? 200 })
    }
    if (handlers.failWith && "status" in handlers.failWith) {
      return new Response("boom", { status: handlers.failWith.status })
    }
    if (handlers.failWith && "body" in handlers.failWith) {
      return new Response(JSON.stringify(handlers.failWith.body), { status: 200 })
    }
    const action = new URL(url).searchParams.get("action")
    const result =
      action === "eth_getTransactionReceipt"
        ? handlers.receipt ?? null
        : action === "eth_getTransactionByHash"
          ? handlers.tx ?? null
          : action === "eth_getBlockByNumber"
            ? { number: new URL(url).searchParams.get("tag"), timestamp: hex(handlers.blockTime ?? BLOCK_TIME_S) }
            : hex(handlers.latest ?? 1000)
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 })
  })
  return { fn: fn as unknown as typeof fetch, calls, mock: fn }
}

const base = {
  config: { ...config, bitcoinApiBase: "https://mempool.test/api" },
  txHash: HASH,
  address: WALLET,
  requiredConfirmations: 64,
}

// Quote made 10 minutes before the block, expiring 20 minutes after it.
const window = { notBefore: BLOCK_TIME_MS - 10 * 60_000, notAfter: BLOCK_TIME_MS + 20 * 60_000 }

const transferLog = (contract: string, to: string, amount: number) => ({
  address: contract,
  topics: [ERC20_TRANSFER_TOPIC, pad(OTHER), pad(to)],
  data: hex(amount),
})

describe("verifyTransaction: ERC-20", () => {
  // 29.99 USDC plus 4,217 micro-USDC of dust.
  const QUOTED = 29_994_217
  const run = (receipt: Json, opts: { latest?: number; expected?: number; blockTime?: number } = {}) => {
    const f = fakeFetch({ receipt, latest: opts.latest ?? 1000, blockTime: opts.blockTime })
    return verifyTransaction({
      ...base,
      chain: "polygon",
      token: usdc,
      expectedUnits: BigInt(opts.expected ?? QUOTED),
      window,
      fetchFn: f.fn,
    })
  }
  const paid = (amount: number, to = WALLET) => ({
    status: "0x1",
    blockNumber: hex(900),
    logs: [transferLog(usdc.contract!, to, amount)],
  })

  it("confirms a transfer of exactly the quoted amount with enough confirmations", async () => {
    expect(await run(paid(QUOTED))).toMatchObject({
      state: "confirmed",
      confirmations: 101,
      received: BigInt(QUOTED),
      blockTime: BLOCK_TIME_MS,
    })
  })

  it("rejects an overpayment: only the exact amount matches", async () => {
    expect(await run(paid(QUOTED + 1))).toMatchObject({ state: "rejected", code: "amount_mismatch" })
    expect(await run(paid(50_000_000))).toMatchObject({ state: "rejected", code: "amount_mismatch" })
  })

  it("rejects an underpayment, even by one unit", async () => {
    expect(await run(paid(QUOTED - 1))).toMatchObject({ state: "rejected", code: "amount_mismatch" })
  })

  it("rejects the order total without the dust", async () => {
    expect(await run(paid(29_990_000))).toMatchObject({ state: "rejected", code: "amount_mismatch" })
  })

  it("stays pending until the required confirmations", async () => {
    const result = await run({ ...paid(QUOTED), blockNumber: hex(990) })
    expect(result).toMatchObject({ state: "pending", confirmations: 11, required: 64 })
  })

  it("rejects a transfer mined before the quote (minus clock skew)", async () => {
    const early = BLOCK_TIME_S - 11 * 60 // one minute before notBefore
    expect(await run(paid(QUOTED), { blockTime: early })).toMatchObject({
      state: "rejected",
      code: "before_quote",
    })
  })

  it("judges expiry by block time: inside the window passes, after it fails", async () => {
    const lastSecond = Math.floor(window.notAfter / 1000)
    expect(await run(paid(QUOTED), { blockTime: lastSecond })).toMatchObject({ state: "confirmed" })
    expect(await run(paid(QUOTED), { blockTime: lastSecond + 1 })).toMatchObject({
      state: "rejected",
      code: "after_expiry",
    })
  })

  it("asks the explorer for the receipt's block", async () => {
    const f = fakeFetch({ receipt: paid(QUOTED), latest: 1000 })
    await verifyTransaction({ ...base, chain: "polygon", token: usdc, expectedUnits: BigInt(QUOTED), window, fetchFn: f.fn })
    const blockCall = f.calls.map((c) => new URL(c)).find((u) => u.searchParams.get("action") === "eth_getBlockByNumber")
    expect(blockCall?.searchParams.get("tag")).toBe(hex(900))
  })

  it("rejects a transfer to somebody else", async () => {
    expect(await run(paid(QUOTED, OTHER))).toMatchObject({ state: "rejected", code: "wrong_recipient" })
  })

  it("rejects a look-alike token (Transfer log from a different contract)", async () => {
    const result = await run({
      status: "0x1",
      blockNumber: hex(900),
      logs: [transferLog("0x3333333333333333333333333333333333333333", WALLET, QUOTED)],
    })
    expect(result).toMatchObject({ state: "rejected", code: "wrong_recipient" })
  })

  it("rejects a reverted transaction", async () => {
    const result = await run({ status: "0x0", blockNumber: hex(900), logs: [] })
    expect(result).toMatchObject({ state: "rejected", code: "tx_failed" })
  })

  it("sums several transfers to the wallet in one transaction", async () => {
    const result = await run({
      status: "0x1",
      blockNumber: hex(900),
      logs: [
        transferLog(usdc.contract!, WALLET, 10_000_000),
        transferLog(usdc.contract!, WALLET, QUOTED - 10_000_000),
      ],
    })
    expect(result.state).toBe("confirmed")
  })

  it("reports not_found when the explorer has no receipt", async () => {
    expect(await run(null)).toEqual({ state: "not_found" })
  })
})

describe("verifyTransaction: native EVM", () => {
  const run = (tx: Json, expected = BigInt(5)) => {
    const f = fakeFetch({ receipt: { status: "0x1", blockNumber: hex(500), logs: [] }, tx, latest: 600 })
    return verifyTransaction({ ...base, chain: "polygon", token: pol, expectedUnits: expected, window, fetchFn: f.fn })
  }

  it("confirms a native transfer of the exact amount to the wallet", async () => {
    expect(await run({ to: WALLET.toUpperCase().replace("0X", "0x"), value: hex(5) })).toMatchObject({
      state: "confirmed",
    })
  })

  it("rejects a native transfer to another address", async () => {
    expect(await run({ to: OTHER, value: hex(5) })).toMatchObject({ state: "rejected", code: "wrong_recipient" })
  })

  it("does not credit contract-wallet internal transfers, and says to use a regular wallet", async () => {
    // A smart-contract wallet calls its own contract; the POL reaches the
    // store only through an internal transaction, invisible here.
    const result = await run({ to: "0x4444444444444444444444444444444444444444", value: hex(0) })
    expect(result).toMatchObject({ state: "rejected", code: "wrong_recipient" })
    expect((result as { message: string }).message).toMatch(/regular wallet/)
  })

  it("rejects a short or a larger native payment", async () => {
    expect(await run({ to: WALLET, value: hex(4) })).toMatchObject({ state: "rejected", code: "amount_mismatch" })
    expect(await run({ to: WALLET, value: hex(6) })).toMatchObject({ state: "rejected", code: "amount_mismatch" })
  })
})

describe("verifyTransaction: explorer failures", () => {
  it("throws ExplorerError on HTTP errors", async () => {
    const f = fakeFetch({ failWith: { status: 500 } })
    await expect(
      verifyTransaction({ ...base, chain: "polygon", token: usdc, expectedUnits: BigInt(1), fetchFn: f.fn })
    ).rejects.toBeInstanceOf(ExplorerError)
  })

  it("throws ExplorerError on Etherscan API errors (bad key, rate limit)", async () => {
    const f = fakeFetch({ failWith: { body: { status: "0", message: "NOTOK", result: "Invalid API Key" } } })
    await expect(
      verifyTransaction({ ...base, chain: "polygon", token: usdc, expectedUnits: BigInt(1), fetchFn: f.fn })
    ).rejects.toBeInstanceOf(ExplorerError)
  })

  it("sends the chain id and API key to Etherscan v2", async () => {
    const f = fakeFetch({ receipt: null })
    await verifyTransaction({ ...base, chain: "polygon", token: usdc, expectedUnits: BigInt(1), fetchFn: f.fn })
    const url = new URL(f.calls[0])
    expect(url.origin + url.pathname).toBe("https://api.etherscan.io/v2/api")
    expect(url.searchParams.get("chainid")).toBe("137")
    expect(url.searchParams.get("apikey")).toBe("test-key")
  })
})

describe("verifyTransaction: Bitcoin", () => {
  const QUOTED = 166_912 // 166,667 sats + 245 sats of dust
  const run = (
    btcResp: { status: number; body?: Json; tip?: string },
    opts: { expected?: number; now?: number } = {}
  ) => {
    const f = fakeFetch({ btc: btcResp })
    return verifyTransaction({
      ...base,
      txHash: BTC_HASH,
      address: BTC_WALLET,
      chain: "bitcoin",
      token: btc,
      expectedUnits: BigInt(opts.expected ?? QUOTED),
      window,
      now: opts.now ?? BLOCK_TIME_MS,
      requiredConfirmations: 2,
      fetchFn: f.fn,
    })
  }

  const body = (value: number, address = BTC_WALLET, confirmed = true, blockTimeS = BLOCK_TIME_S) => ({
    status: confirmed
      ? { confirmed: true, block_height: 99, block_time: blockTimeS }
      : { confirmed: false },
    vout: [
      { scriptpubkey_address: "bc1qother0000000000000000000000000000000", value: 1000 },
      { scriptpubkey_address: address, value },
    ],
  })

  it("confirms an exact payment with enough confirmations", async () => {
    expect(await run({ status: 200, body: body(QUOTED), tip: "100" })).toMatchObject({
      state: "confirmed",
      confirmations: 2,
      blockTime: BLOCK_TIME_MS,
    })
  })

  it("stays pending with too few confirmations or while unconfirmed", async () => {
    expect(await run({ status: 200, body: body(QUOTED), tip: "99" })).toMatchObject({ state: "pending", confirmations: 1 })
    expect(await run({ status: 200, body: body(QUOTED, BTC_WALLET, false) })).toMatchObject({
      state: "pending",
      confirmations: 0,
      blockTime: null,
    })
  })

  it("gives up on a transaction still unmined after the window closed", async () => {
    expect(
      await run({ status: 200, body: body(QUOTED, BTC_WALLET, false) }, { now: window.notAfter + 1 })
    ).toMatchObject({ state: "rejected", code: "after_expiry" })
  })

  it("rejects blocks outside the quote window", async () => {
    expect(
      await run({ status: 200, body: body(QUOTED, BTC_WALLET, true, BLOCK_TIME_S - 3600), tip: "100" })
    ).toMatchObject({ state: "rejected", code: "before_quote" })
    expect(
      await run({ status: 200, body: body(QUOTED, BTC_WALLET, true, BLOCK_TIME_S + 3600), tip: "100" })
    ).toMatchObject({ state: "rejected", code: "after_expiry" })
  })

  it("rejects wrong recipient and any amount other than the quote", async () => {
    expect(await run({ status: 200, body: body(QUOTED, "bc1qsomeoneelse000000000000000000000000") })).toMatchObject({
      state: "rejected",
      code: "wrong_recipient",
    })
    expect(await run({ status: 200, body: body(QUOTED - 1) })).toMatchObject({ state: "rejected", code: "amount_mismatch" })
    expect(await run({ status: 200, body: body(QUOTED + 1) })).toMatchObject({ state: "rejected", code: "amount_mismatch" })
  })

  it("reports not_found on 404 and ExplorerError on 5xx", async () => {
    expect(await run({ status: 404 })).toEqual({ state: "not_found" })
    await expect(run({ status: 503 })).rejects.toBeInstanceOf(ExplorerError)
  })
})
