import { MedusaError } from "@medusajs/framework/utils"

/** Match core product reads: a publishable key must have an assigned channel. */
export function requireSearchChannels(channels: string[] | undefined): string[] {
  if (!channels?.length) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "Publishable key must have a sales channel assigned")
  }
  return channels
}
