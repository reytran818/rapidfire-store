"use client"

import dynamic from "next/dynamic"

// The reporting switch stays server-side; the existing listener still starts at idle.
const ErrorBeacon = dynamic(() => import("./error-beacon"), { ssr: false })
export default ErrorBeacon
