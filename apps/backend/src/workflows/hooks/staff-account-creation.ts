import { guardDirectStaffCreation } from "../../lib/staff/account-creation"

// Workflow resources load for the native user command even when HTTP entrypoints are skipped.
// Keep its user-creation compensation settled before it can bind an identity outside the workflow.
guardDirectStaffCreation()
