import { installCryptoCompletionGuard } from "../../lib/crypto-completion"

// Discovery installs this on every worker, for HTTP completion and recovery jobs.
installCryptoCompletionGuard()
