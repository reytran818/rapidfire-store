import { installReturnStockEvidence } from "../../lib/inventory/return-stock-evidence"

// Install during workflow discovery, before HTTP requests and worker jobs.
installReturnStockEvidence()
