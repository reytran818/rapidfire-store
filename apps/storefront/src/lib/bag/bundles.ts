"use client"

import { addBundleToBag as addBundle, removeBundleFromBag as removeBundle } from "@lib/data/deals"
import { track } from "./queue"

// The deal writers, on their own so the Deals page does not import every cart writer.
export const addBundleToBag = track(addBundle)
export const removeBundleFromBag = track(removeBundle)
