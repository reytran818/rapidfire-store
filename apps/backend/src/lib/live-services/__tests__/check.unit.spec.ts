import {
  KNOWN_BITCOIN_TX,
  KNOWN_ETHEREUM_TX,
  formatReport,
  hasFailure,
  redactSecrets,
  runLiveServiceChecks,
  type LiveCheckDeps,
  type ServiceReport,
} from "../check"

const BTC_WALLET = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"
const EVM_WALLET = "0x1111111111111111111111111111111111111111"

type FetchCall = { url: string }

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

/** A fetch double that knows the two public transactions and records every call. */
function explorerFetch(calls: FetchCall[], overrides: { btc?: Response; eth?: Response } = {}): typeof fetch {
  return (async (input: unknown) => {
    const url = String(input)
    calls.push({ url })
    if (url.includes("/tx/")) {
      return overrides.btc ?? jsonResponse(200, { txid: KNOWN_BITCOIN_TX, status: { confirmed: true } })
    }
    return overrides.eth ?? jsonResponse(200, { jsonrpc: "2.0", result: { hash: KNOWN_ETHEREUM_TX } })
  }) as typeof fetch
}

function deps(overrides: Partial<LiveCheckDeps> = {}): LiveCheckDeps {
  return { env: {}, send: false, write: false, fetchFn: explorerFetch([]), ...overrides }
}

const byService = (reports: ServiceReport[], name: string) => {
  const found = reports.find((r) => r.service === name)
  if (!found) throw new Error(`no report for ${name}: ${reports.map((r) => r.service).join(", ")}`)
  return found
}

describe("runLiveServiceChecks with nothing configured", () => {
  it("reports every service as not configured and no failure", async () => {
    const reports = await runLiveServiceChecks(deps())
    expect(reports.map((r) => r.service)).toEqual([
      "email provider",
      "file storage",
      "redis",
      "crypto explorer: bitcoin",
      "crypto explorer: ethereum",
      "octoswitch",
      "cash app",
    ])
    for (const report of reports) {
      // The development default for file storage is local disk, which is a configured provider.
      if (report.service === "file storage") continue
      expect(report.status).toBe("not_configured")
    }
    expect(hasFailure(reports)).toBe(false)
  })
})

describe("email provider", () => {
  const resend = { EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_secret_key_value", EMAIL_FROM: "Shop <orders@example.com>" }

  it("treats unset, local and none as not configured", async () => {
    for (const provider of [undefined, "local", "none"]) {
      const reports = await runLiveServiceChecks(deps({ env: { EMAIL_PROVIDER: provider } }))
      expect(byService(reports, "email provider").status).toBe("not_configured")
    }
  })

  it("fails when a real provider is missing its key, naming the variable but not any value", async () => {
    const reports = await runLiveServiceChecks(deps({ env: { EMAIL_PROVIDER: "resend", EMAIL_FROM: "a@example.com" } }))
    const email = byService(reports, "email provider")
    expect(email.status).toBe("failing")
    expect(email.detail).toContain("RESEND_API_KEY")
  })

  it("fails a production setup that uses the log-only provider", async () => {
    const reports = await runLiveServiceChecks(deps({ env: { EMAIL_PROVIDER: "local", NODE_ENV: "production" } }))
    expect(byService(reports, "email provider").status).toBe("failing")
  })

  it("does not send anything without send mode", async () => {
    const sendTestEmail = jest.fn()
    const reports = await runLiveServiceChecks(deps({ env: resend, sendTestEmail }))
    const email = byService(reports, "email provider")
    expect(email.status).toBe("skipped")
    expect(email.detail).toContain("-- --send")
    expect(sendTestEmail).not.toHaveBeenCalled()
  })

  it("sends one message, only to the first full address on EMAIL_DEV_ALLOWLIST", async () => {
    const sendTestEmail = jest.fn().mockResolvedValue({ status: "sent" })
    const reports = await runLiveServiceChecks(
      deps({ env: { ...resend, EMAIL_DEV_ALLOWLIST: "@example.org, Tester@Example.com, other@example.com" }, send: true, sendTestEmail })
    )
    expect(sendTestEmail).toHaveBeenCalledTimes(1)
    expect(sendTestEmail).toHaveBeenCalledWith("tester@example.com")
    expect(byService(reports, "email provider").status).toBe("ok")
  })

  it("refuses to send when the allowlist has no full address", async () => {
    const sendTestEmail = jest.fn()
    for (const list of [undefined, "", "@example.org"]) {
      const reports = await runLiveServiceChecks(deps({ env: { ...resend, EMAIL_DEV_ALLOWLIST: list }, send: true, sendTestEmail }))
      const email = byService(reports, "email provider")
      expect(email.status).toBe("failing")
      expect(email.detail).toContain("EMAIL_DEV_ALLOWLIST")
    }
    expect(sendTestEmail).not.toHaveBeenCalled()
  })

  it("reports a provider failure with its plain reason and hides the key", async () => {
    const sendTestEmail = jest.fn().mockResolvedValue({ status: "failed", reason: "401 for key re_secret_key_value" })
    const reports = await runLiveServiceChecks(
      deps({ env: { ...resend, EMAIL_DEV_ALLOWLIST: "tester@example.com" }, send: true, sendTestEmail })
    )
    const email = byService(reports, "email provider")
    expect(email.status).toBe("failing")
    expect(email.detail).toContain("401")
    expect(email.detail).not.toContain("re_secret_key_value")
  })

  it("reports a send that was skipped by the sender as failing, not ok", async () => {
    const sendTestEmail = jest.fn().mockResolvedValue({ status: "skipped", reason: "data request suppression" })
    const reports = await runLiveServiceChecks(
      deps({ env: { ...resend, EMAIL_DEV_ALLOWLIST: "tester@example.com" }, send: true, sendTestEmail })
    )
    expect(byService(reports, "email provider").status).toBe("failing")
  })
})

describe("file storage", () => {
  const s3 = {
    FILE_PROVIDER: "s3",
    S3_ENDPOINT: "https://abc.r2.cloudflarestorage.com",
    S3_BUCKET: "bucket",
    S3_ACCESS_KEY_ID: "AKIASECRETIDVALUE",
    S3_SECRET_ACCESS_KEY: "supersecretaccesskeyvalue",
    S3_FILE_URL: "https://media.example.com",
  }

  function memoryStore() {
    const objects = new Map<string, string>()
    return {
      objects,
      put: jest.fn(async (name: string, content: string) => {
        objects.set("id_1", content)
        return { id: "id_1", url: `https://media.example.com/${name}` }
      }),
      get: jest.fn(async (id: string) => objects.get(id) ?? null),
      remove: jest.fn(async (id: string) => {
        objects.delete(id)
      }),
    }
  }

  it("puts, reads back and deletes one tiny object", async () => {
    const store = memoryStore()
    const reports = await runLiveServiceChecks(deps({ env: s3, fileStore: store, write: true }))
    expect(byService(reports, "file storage").status).toBe("ok")
    expect(store.put).toHaveBeenCalledTimes(1)
    expect(store.get).toHaveBeenCalledTimes(1)
    expect(store.remove).toHaveBeenCalledTimes(1)
    expect(store.objects.size).toBe(0)
    const content = store.put.mock.calls[0][1] as string
    expect(content.length).toBeLessThan(200)
  })

  it("does not touch storage without write, and says how to run the write check", async () => {
    const store = memoryStore()
    const reports = await runLiveServiceChecks(deps({ env: s3, fileStore: store }))
    const file = byService(reports, "file storage")
    expect(file.status).toBe("skipped")
    expect(file.detail).toContain("--write")
    expect(store.put).not.toHaveBeenCalled()
    expect(store.get).not.toHaveBeenCalled()
    expect(store.remove).not.toHaveBeenCalled()
  })

  it("still validates the settings without write", async () => {
    const store = memoryStore()
    const reports = await runLiveServiceChecks(deps({ env: { FILE_PROVIDER: "s3", S3_BUCKET: "b" }, fileStore: store }))
    expect(byService(reports, "file storage").status).toBe("failing")
    expect(store.put).not.toHaveBeenCalled()
  })

  it("fails when the read-back differs and still deletes the object", async () => {
    const store = memoryStore()
    store.get.mockResolvedValue("something else")
    const reports = await runLiveServiceChecks(deps({ env: s3, fileStore: store, write: true }))
    const file = byService(reports, "file storage")
    expect(file.status).toBe("failing")
    expect(file.detail).toContain("read back")
    expect(store.remove).toHaveBeenCalledTimes(1)
  })

  it("fails with the reason when the upload is refused, with credentials hidden", async () => {
    const store = memoryStore()
    store.put.mockRejectedValue(new Error("AccessDenied for AKIASECRETIDVALUE using supersecretaccesskeyvalue"))
    const reports = await runLiveServiceChecks(deps({ env: s3, fileStore: store, write: true }))
    const file = byService(reports, "file storage")
    expect(file.status).toBe("failing")
    expect(file.detail).toContain("AccessDenied")
    expect(file.detail).not.toContain("AKIASECRETIDVALUE")
    expect(file.detail).not.toContain("supersecretaccesskeyvalue")
    expect(store.remove).not.toHaveBeenCalled()
  })

  it("fails and names the object when the delete fails", async () => {
    const store = memoryStore()
    store.remove.mockRejectedValue(new Error("Forbidden"))
    const reports = await runLiveServiceChecks(deps({ env: s3, fileStore: store, write: true }))
    const file = byService(reports, "file storage")
    expect(file.status).toBe("failing")
    expect(file.detail).toContain("left behind")
    expect(file.detail).toContain("id_1")
  })

  it("fails on incomplete s3 settings without touching storage", async () => {
    const store = memoryStore()
    const reports = await runLiveServiceChecks(deps({ env: { FILE_PROVIDER: "s3", S3_BUCKET: "b" }, fileStore: store, write: true }))
    const file = byService(reports, "file storage")
    expect(file.status).toBe("failing")
    expect(file.detail).toContain("S3_ACCESS_KEY_ID")
    expect(store.put).not.toHaveBeenCalled()
  })

  it("fails a production setup with no FILE_PROVIDER", async () => {
    const reports = await runLiveServiceChecks(deps({ env: { NODE_ENV: "production" } }))
    expect(byService(reports, "file storage").status).toBe("failing")
  })
})

describe("redis", () => {
  it("is ok when the server answers PONG", async () => {
    const redisPing = jest.fn().mockResolvedValue("PONG")
    const reports = await runLiveServiceChecks(deps({ env: { REDIS_URL: "redis://:pw123456@cache.example.com:6379" }, redisPing }))
    expect(byService(reports, "redis").status).toBe("ok")
    expect(redisPing).toHaveBeenCalledWith("redis://:pw123456@cache.example.com:6379")
  })

  it("fails with a plain reason and hides the password in the URL", async () => {
    const redisPing = jest.fn().mockRejectedValue(new Error("connect ECONNREFUSED redis://:pw123456@cache.example.com:6379"))
    const reports = await runLiveServiceChecks(deps({ env: { REDIS_URL: "redis://:pw123456@cache.example.com:6379" }, redisPing }))
    const redis = byService(reports, "redis")
    expect(redis.status).toBe("failing")
    expect(redis.detail).toContain("ECONNREFUSED")
    expect(redis.detail).not.toContain("pw123456")
  })

  it("fails on an unexpected reply", async () => {
    const redisPing = jest.fn().mockResolvedValue("NOPE")
    const reports = await runLiveServiceChecks(deps({ env: { REDIS_URL: "redis://localhost:6379" }, redisPing }))
    expect(byService(reports, "redis").status).toBe("failing")
  })

  it("fails a production setup with no REDIS_URL", async () => {
    const reports = await runLiveServiceChecks(deps({ env: { NODE_ENV: "production" } }))
    expect(byService(reports, "redis").status).toBe("failing")
  })
})

describe("crypto explorers", () => {
  it("looks up the known bitcoin transaction when a bitcoin wallet is set, read-only", async () => {
    const calls: FetchCall[] = []
    const reports = await runLiveServiceChecks(
      deps({ env: { CRYPTO_WALLET_BITCOIN: BTC_WALLET }, fetchFn: explorerFetch(calls) })
    )
    expect(byService(reports, "crypto explorer: bitcoin").status).toBe("ok")
    expect(byService(reports, "crypto explorer: ethereum").status).toBe("not_configured")
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(`https://mempool.space/api/tx/${KNOWN_BITCOIN_TX}`)
  })

  it("looks up the known ethereum transaction when an Etherscan key is set, never leaking the key", async () => {
    const calls: FetchCall[] = []
    const reports = await runLiveServiceChecks(
      deps({ env: { ETHERSCAN_API_KEY: "etherscan-key-value-123", CRYPTO_WALLET_ETHEREUM: EVM_WALLET }, fetchFn: explorerFetch(calls) })
    )
    const eth = byService(reports, "crypto explorer: ethereum")
    expect(eth.status).toBe("ok")
    expect(JSON.stringify(reports)).not.toContain("etherscan-key-value-123")
    expect(calls).toHaveLength(1)
    const url = new URL(calls[0].url)
    expect(url.searchParams.get("chainid")).toBe("1")
    expect(url.searchParams.get("action")).toBe("eth_getTransactionByHash")
    expect(url.searchParams.get("txhash")).toBe(KNOWN_ETHEREUM_TX)
  })

  it("only ever issues GET lookups with the read-only transaction actions", async () => {
    const seen: Array<{ url: string; method?: string }> = []
    const fetchFn = (async (input: unknown, init?: RequestInit) => {
      seen.push({ url: String(input), method: init?.method })
      return String(input).includes("/tx/")
        ? jsonResponse(200, { txid: KNOWN_BITCOIN_TX })
        : jsonResponse(200, { result: { hash: KNOWN_ETHEREUM_TX } })
    }) as typeof fetch
    await runLiveServiceChecks(
      deps({ env: { CRYPTO_WALLET_BITCOIN: BTC_WALLET, ETHERSCAN_API_KEY: "k-123456" }, fetchFn })
    )
    expect(seen.length).toBe(2)
    for (const call of seen) expect([undefined, "GET"]).toContain(call.method)
    expect(seen.some((c) => /eth_sendRawTransaction|sendrawtransaction|\/tx$/i.test(c.url))).toBe(false)
  })

  it("fails when the explorer does not know the transaction", async () => {
    const reports = await runLiveServiceChecks(
      deps({
        env: { CRYPTO_WALLET_BITCOIN: BTC_WALLET },
        fetchFn: explorerFetch([], { btc: jsonResponse(404, "Transaction not found") }),
      })
    )
    const btc = byService(reports, "crypto explorer: bitcoin")
    expect(btc.status).toBe("failing")
    expect(btc.detail).toContain("404")
  })

  it("fails on an Etherscan API-level error such as a bad key", async () => {
    const reports = await runLiveServiceChecks(
      deps({
        env: { ETHERSCAN_API_KEY: "bad-key-value-1" },
        fetchFn: explorerFetch([], { eth: jsonResponse(200, { status: "0", message: "NOTOK", result: "Invalid API Key" }) }),
      })
    )
    const eth = byService(reports, "crypto explorer: ethereum")
    expect(eth.status).toBe("failing")
    expect(eth.detail).toContain("Invalid API Key")
  })

  it("fails when the request itself throws", async () => {
    const fetchFn = (async () => {
      throw new Error("getaddrinfo ENOTFOUND mempool.space")
    }) as typeof fetch
    const reports = await runLiveServiceChecks(deps({ env: { CRYPTO_WALLET_BITCOIN: BTC_WALLET }, fetchFn }))
    const btc = byService(reports, "crypto explorer: bitcoin")
    expect(btc.status).toBe("failing")
    expect(btc.detail).toContain("ENOTFOUND")
  })

  it("honours the explorer base overrides", async () => {
    const calls: FetchCall[] = []
    await runLiveServiceChecks(
      deps({ env: { CRYPTO_WALLET_BITCOIN: BTC_WALLET, BITCOIN_API_BASE_URL: "https://explorer.example.com/api/" }, fetchFn: explorerFetch(calls) })
    )
    expect(calls[0].url).toBe(`https://explorer.example.com/api/tx/${KNOWN_BITCOIN_TX}`)
  })
})

describe("octoswitch", () => {
  it("is not configured without a key", async () => {
    const reports = await runLiveServiceChecks(deps())
    expect(byService(reports, "octoswitch").status).toBe("not_configured")
  })

  it("is skipped, with the mode, when a key is set because the plugin has no health call", async () => {
    const calls: FetchCall[] = []
    const reports = await runLiveServiceChecks(
      deps({ env: { OCTOPAY_API_KEY: "octo-secret-key", OCTOPAY_MODE: "sandbox" }, fetchFn: explorerFetch(calls) })
    )
    const octo = byService(reports, "octoswitch")
    expect(octo.status).toBe("skipped")
    expect(octo.detail).toContain("sandbox")
    expect(octo.detail).not.toContain("octo-secret-key")
    expect(calls).toHaveLength(0)
  })

  it("says live mode plainly", async () => {
    const reports = await runLiveServiceChecks(deps({ env: { OCTOPAY_API_KEY: "octo-secret-key", OCTOPAY_MODE: "live" } }))
    expect(byService(reports, "octoswitch").detail).toContain("live")
  })

  it("sends staff to the admin page when this store is a sub-store, whatever merchant key is left over", async () => {
    const octo = byService(await runLiveServiceChecks(deps({ env: { OCTOPAY_SUBSTORE: "true", OCTOPAY_API_KEY: "octo-secret-key" } })), "octoswitch")
    expect(octo).toMatchObject({ status: "skipped", detail: expect.stringContaining("sub-store") })
  })
})

describe("cash app", () => {
  it("is ok with a valid cashtag and never prints it", async () => {
    const reports = await runLiveServiceChecks(deps({ env: { CASHAPP_CASHTAG: "$ExampleShop" } }))
    const cash = byService(reports, "cash app")
    expect(cash.status).toBe("ok")
    expect(cash.detail).not.toContain("ExampleShop")
  })

  it("is not configured when unset", async () => {
    const reports = await runLiveServiceChecks(deps({ env: { CASHAPP_CASHTAG: "  " } }))
    expect(byService(reports, "cash app").status).toBe("not_configured")
  })

  it("fails when set but not a valid cashtag", async () => {
    const reports = await runLiveServiceChecks(deps({ env: { CASHAPP_CASHTAG: "$$$ no spaces!" } }))
    expect(byService(reports, "cash app").status).toBe("failing")
  })
})

describe("a check that throws unexpectedly", () => {
  it("becomes a failing report and does not stop the other checks", async () => {
    const redisPing = jest.fn(() => {
      throw new Error("synchronous boom")
    })
    const reports = await runLiveServiceChecks(deps({ env: { REDIS_URL: "redis://localhost:6379", CASHAPP_CASHTAG: "Shop" }, redisPing }))
    expect(byService(reports, "redis").status).toBe("failing")
    expect(byService(reports, "cash app").status).toBe("ok")
  })
})

describe("redactSecrets", () => {
  it("replaces secret values and credentials embedded in URLs", () => {
    const env = { RESEND_API_KEY: "re_abcdef123", REDIS_URL: "redis://user:hunter2xx@host:6379", S3_BUCKET: "public-bucket" }
    const text = redactSecrets("key re_abcdef123 and redis://user:hunter2xx@host:6379 and https://u:p4ssw0rd@x.example.com bucket public-bucket", env)
    expect(text).not.toContain("re_abcdef123")
    expect(text).not.toContain("hunter2xx")
    expect(text).not.toContain("p4ssw0rd")
    expect(text).toContain("public-bucket")
  })

  it("ignores very short values that would mangle ordinary text", () => {
    expect(redactSecrets("a and ab", { API_KEY: "a" })).toBe("a and ab")
  })
})

describe("report formatting", () => {
  const reports: ServiceReport[] = [
    { service: "redis", status: "ok", detail: "answered PONG" },
    { service: "cash app", status: "not_configured", detail: "CASHAPP_CASHTAG is not set" },
    { service: "file storage", status: "failing", detail: "upload refused" },
    { service: "octoswitch", status: "skipped", detail: "no health call" },
  ]

  it("prints one line per service with a plain label and a summary", () => {
    const text = formatReport(reports)
    expect(text).toContain("OK")
    expect(text).toContain("NOT CONFIGURED")
    expect(text).toContain("FAILING")
    expect(text).toContain("SKIPPED")
    expect(text).toMatch(/1 ok, 1 not configured, 1 failing, 1 skipped/)
    expect(text.split("\n").filter((line) => line.includes("redis")).length).toBe(1)
  })

  it("flags failure only for failing services", () => {
    expect(hasFailure(reports)).toBe(true)
    expect(hasFailure(reports.filter((r) => r.status !== "failing"))).toBe(false)
  })
})
