import { MedusaService } from "@medusajs/framework/utils"
import CryptoQuoteSlot from "./models/crypto-quote-slot"
import CryptoSessionState from "./models/crypto-session-state"
import CryptoUsedTx from "./models/crypto-used-tx"

class CryptoLedgerModuleService extends MedusaService({
  CryptoUsedTx,
  CryptoQuoteSlot,
  CryptoSessionState,
}) {}

export default CryptoLedgerModuleService
