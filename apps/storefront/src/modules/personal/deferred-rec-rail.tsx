"use client"

import dynamic from "next/dynamic"

// Preserve server-rendered cards while keeping empty recommendation rails out of initial JS.
const RecRail = dynamic(() => import("@modules/products/components/rec-rail"))
export default RecRail
