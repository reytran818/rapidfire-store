// The only part of a reviewer's identity the public sees: first name + last initial ("Alex R."). A customer with no
// usable name is "Verified customer". Never the email, the full surname, or an id.

const clean = (value: string | null | undefined) =>
  (value ?? "")
    .replace(/[\p{C}\p{Z}]+/gu, " ")
    .replace(/[^\p{L}\p{M}' -]/gu, "")
    .trim()

export const ANONYMOUS_NAME = "Verified customer"

export function reviewerDisplayName(first: string | null | undefined, last: string | null | undefined): string {
  // An email address or digits typed into the name field must never reach a public page.
  if (/[@\d]/.test(first ?? "")) return ANONYMOUS_NAME
  const f = clean(first).split(" ")[0]?.slice(0, 24)
  if (!f) return ANONYMOUS_NAME
  const l = Array.from(clean(last).replace(/^[-' ]+/, ""))[0]
  const first_ = f.charAt(0).toUpperCase() + f.slice(1)
  return l ? `${first_} ${l.toUpperCase()}.` : first_
}
