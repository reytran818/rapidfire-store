import {
  buildPaymentUri,
  centsToTokenUnits,
  decimalToUnits,
  formatUnits,
  priceToScaled,
  roundUpToStep,
  usdToCents,
} from "../lib/amounts"
import { getToken } from "../lib/chains"

const usdc = getToken("polygon", "usdc")!
const eth = getToken("ethereum", "eth")!
const btc = getToken("bitcoin", "btc")!

describe("usdToCents", () => {
  it("parses major units", () => {
    expect(usdToCents("29.99")).toBe(BigInt(2999))
    expect(usdToCents("100")).toBe(BigInt(10000))
    expect(usdToCents("0.5")).toBe(BigInt(50))
  })

  it("rounds sub-cent amounts up, never down", () => {
    expect(usdToCents("10.001")).toBe(BigInt(1001))
    expect(usdToCents("10.000")).toBe(BigInt(1000))
  })

  it("rejects malformed input", () => {
    expect(() => usdToCents("-5")).toThrow()
    expect(() => usdToCents("abc")).toThrow()
    expect(() => usdToCents("1e5")).toThrow()
  })
})

describe("centsToTokenUnits", () => {
  it("converts stablecoins 1:1 using 6 decimals", () => {
    // $29.99 -> 29.990000 USDC
    expect(centsToTokenUnits(BigInt(2999), usdc)).toBe(BigInt(29_990_000))
    expect(formatUnits(BigInt(29_990_000), 6)).toBe("29.99")
  })

  it("converts native assets with a USD price and rounds up", () => {
    // $100 at $2,500/ETH = 0.04 ETH exactly
    const price = priceToScaled(2500)
    expect(centsToTokenUnits(BigInt(10_000), eth, price)).toBe(BigInt("40000000000000000"))
    // $100 at $60,000/BTC = 0.00166666.. BTC -> rounds up to 166667 sats
    expect(centsToTokenUnits(BigInt(10_000), btc, priceToScaled(60_000))).toBe(BigInt(166_667))
  })

  it("requires a price for native assets", () => {
    expect(() => centsToTokenUnits(BigInt(100), eth)).toThrow()
  })

  it("rejects non-positive amounts", () => {
    expect(() => centsToTokenUnits(BigInt(0), usdc)).toThrow()
  })
})

describe("priceToScaled", () => {
  it("scales to 1e8 and rejects bad prices", () => {
    expect(priceToScaled(1.5)).toBe(BigInt(150_000_000))
    expect(() => priceToScaled(0)).toThrow()
    expect(() => priceToScaled(NaN)).toThrow()
  })
})

describe("formatUnits / decimalToUnits", () => {
  it("round-trips and trims zeros", () => {
    expect(formatUnits(BigInt(166_667), 8)).toBe("0.00166667")
    expect(formatUnits(BigInt(1_000_000), 6)).toBe("1")
    expect(formatUnits(BigInt(5), 6)).toBe("0.000005")
    expect(decimalToUnits("0.00166667", 8)).toBe(BigInt(166_667))
  })
})

describe("roundUpToStep", () => {
  it("rounds up to a whole step and leaves exact multiples alone", () => {
    const gwei = BigInt(1_000_000_000)
    expect(roundUpToStep(BigInt("40000000000000001"), gwei)).toBe(BigInt("40000001000000000"))
    expect(roundUpToStep(BigInt("40000000000000000"), gwei)).toBe(BigInt("40000000000000000"))
  })

  it("is a no-op for a step of one unit", () => {
    expect(roundUpToStep(BigInt(166_667), BigInt(1))).toBe(BigInt(166_667))
  })
})

describe("buildPaymentUri", () => {
  it("builds BIP21 for bitcoin", () => {
    expect(
      buildPaymentUri({ chain: "bitcoin", token: btc, address: "bc1qxyz", amountRaw: BigInt(166_667) })
    ).toBe("bitcoin:bc1qxyz?amount=0.00166667")
  })

  it("builds EIP-681 for tokens and native assets", () => {
    const to = "0x1111111111111111111111111111111111111111"
    expect(
      buildPaymentUri({ chain: "polygon", token: usdc, address: to, amountRaw: BigInt(29_990_000) })
    ).toBe(`ethereum:${usdc.contract}@137/transfer?address=${to}&uint256=29990000`)
    expect(
      buildPaymentUri({ chain: "ethereum", token: eth, address: to, amountRaw: BigInt(5) })
    ).toBe(`ethereum:${to}@1?value=5`)
  })
})
