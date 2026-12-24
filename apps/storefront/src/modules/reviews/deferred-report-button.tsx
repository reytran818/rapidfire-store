"use client"

import dynamic from "next/dynamic"

// Keep the existing server-rendered button; empty review lists need no report implementation.
const ReportButton = dynamic(() => import("./report-button"))
export default ReportButton
