import { isIP } from "node:net"

/**
 * The address a rate limit or a reader key is counted on: IPv4 unchanged, IPv6 reduced to its /64 (one subscriber owns
 * a whole /64, so rotating addresses inside it must not look like many readers).
 */
export function rateAddress(ip: string): string {
  if (isIP(ip) !== 6) return ip
  const [left, right = ""] = ip.toLowerCase().split("::")
  const l = left ? left.split(":") : []
  const r = right ? right.split(":") : []
  const groups = ip.includes("::") ? [...l, ...Array(Math.max(0, 8 - l.length - r.length)).fill("0"), ...r] : l
  return groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ""))
    .join(":")
}
