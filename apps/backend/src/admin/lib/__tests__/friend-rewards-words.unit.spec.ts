import { pointsInWords, rewardInWords, stateInWords } from "../friend-rewards-words"

it("says points and dollars together", () => {
  expect(pointsInWords(1000)).toBe("1,000 points ($10.00)")
  expect(pointsInWords(150)).toBe("150 points ($1.50)")
})

it("names both sides, or only the inviter when the friend gets nothing", () => {
  expect(rewardInWords(1000, 1000)).toBe("The inviter gets 1,000 points ($10.00) and the friend gets 1,000 points ($10.00).")
  expect(rewardInWords(1000, 0)).toContain("The friend gets no points.")
})

it("has a plain sentence for every state", () => {
  for (const s of ["joined", "ordered", "pending", "earned", "reversed", "refused"]) {
    expect(stateInWords(s, "2026-12-14T20:00:00Z")).toMatch(/^[A-Z][a-z]/)
  }
  expect(stateInWords("pending", "2026-12-14T20:00:00Z")).toContain("2026")
})
