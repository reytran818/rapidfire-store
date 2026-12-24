"use client"

import { reorderAction as reorder } from "@lib/data/personalization"
import { track } from "./queue"

// The Buy again rail's one writer, on its own so the home page's rails do not import every cart writer.
export const reorderAction = track(reorder)
