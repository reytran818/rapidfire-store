import { decideReservation } from "../lib/duplicate"
import { isValidVerification, signVerification } from "../lib/signature"

describe("decideReservation (duplicate-hash and takeover rules)", () => {
  const MINE = "10004217"
  const THEIRS = "200003105"
  const held = (over: Partial<{ payment_session_id: string; expected_amount: string; received_amount: string | null }> = {}) => ({
    payment_session_id: "payses_1",
    expected_amount: THEIRS,
    received_amount: THEIRS as string | null,
    ...over,
  })
  const decide = (args: Partial<Parameters<typeof decideReservation>[0]>) =>
    decideReservation({
      existing: null,
      sessionId: "payses_2",
      sessionAmount: MINE,
      ownerSessionExists: true,
      verifiedAmount: MINE,
      ...args,
    })

  it("creates a reservation for a hash never seen before (mined or not)", () => {
    expect(decide({})).toBe("create")
    expect(decide({ verifiedAmount: null })).toBe("create")
  })

  it("is idempotent for the session that already holds the hash", () => {
    expect(decide({ existing: held({ payment_session_id: "payses_2" }) })).toBe("reuse")
  })

  it("refuses a hash held by another live session", () => {
    expect(decide({ existing: held() })).toBe("duplicate")
  })

  it("keeps an unmined hash reserved for its holder but marks another unmined claim as contested", () => {
    // Not "duplicate": the second session may be the real payer (front-running).
    expect(decide({ existing: held({ received_amount: null }), verifiedAmount: null })).toBe("contested")
  })

  it("takes over only when the holder no longer exists AND its exact amount matches this quote", () => {
    expect(
      decide({ existing: held({ expected_amount: MINE, received_amount: MINE }), ownerSessionExists: false })
    ).toBe("takeover")
    expect(
      decide({ existing: held({ expected_amount: MINE, received_amount: null }), ownerSessionExists: false, verifiedAmount: null })
    ).toBe("takeover")
  })

  it("refuses a takeover from a deleted session whose amount differs", () => {
    expect(decide({ existing: held(), ownerSessionExists: false })).toBe("duplicate")
    expect(
      decide({ existing: held({ received_amount: null }), ownerSessionExists: false, verifiedAmount: null })
    ).toBe("contested")
  })

  it("refuses a takeover from a live session even with the same amount", () => {
    expect(decide({ existing: held({ expected_amount: MINE, received_amount: MINE }) })).toBe("duplicate")
  })

  it("lets a mined, exactly matching transaction displace an unverified reservation the holder could never use", () => {
    // Someone copied the hash from the mempool into their own session first.
    expect(decide({ existing: held({ received_amount: null }) })).toBe("displace")
  })

  it("never displaces a reservation whose holder was quoted the transaction's amount, or was verified", () => {
    expect(decide({ existing: held({ expected_amount: MINE, received_amount: null }) })).toBe("duplicate")
    expect(decide({ existing: held({ received_amount: THEIRS }) })).toBe("duplicate")
  })
})

describe("verification signature", () => {
  const claim = {
    session_id: "payses_1",
    chain: "polygon",
    token: "usdc",
    address: "0xAbC0000000000000000000000000000000000001",
    amount: "29990000",
    tx_hash: "0x" + "ab".repeat(32),
  }

  it("accepts a signature made with the same secret", () => {
    const sig = signVerification("secret", claim)
    expect(isValidVerification("secret", claim, sig)).toBe(true)
  })

  it("rejects tampering with any signed field", () => {
    const sig = signVerification("secret", claim)
    for (const field of ["session_id", "chain", "token", "address", "amount", "tx_hash"] as const) {
      expect(isValidVerification("secret", { ...claim, [field]: claim[field] + "0" }, sig)).toBe(false)
    }
  })

  it("rejects a wrong secret, missing secret or malformed signature", () => {
    const sig = signVerification("secret", claim)
    expect(isValidVerification("other", claim, sig)).toBe(false)
    expect(isValidVerification(undefined, claim, sig)).toBe(false)
    expect(isValidVerification("secret", claim, "nothex")).toBe(false)
    expect(isValidVerification("secret", claim, undefined)).toBe(false)
  })
})
