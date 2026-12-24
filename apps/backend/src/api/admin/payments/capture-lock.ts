import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { withPaymentCaptureLock, withPaymentCollectionCaptureLock } from "../../../workflows/loyalty/order-payment-lock"

// Keep the renewable lock through the core handler's response. A disconnect does not stop its provider call.
async function holdCaptureResponse(res: MedusaResponse, next: MedusaNextFunction, lock: (work: () => Promise<void>) => Promise<unknown>) {
  let handedOff = false
  try {
    await lock(() => new Promise<void>((resolve, reject) => {
      const originalEnd = res.end
      const done = () => {
        res.removeListener("finish", done)
        res.end = originalEnd
        resolve()
      }
      res.once("finish", done)
      res.end = ((...args: any[]) => {
        try { return originalEnd.apply(res, args as never) }
        finally { if (res.destroyed) done() }
      }) as typeof res.end
      handedOff = true
      try { next() } catch (error) { done(); reject(error) }
    }))
  } catch (error) {
    if (!handedOff) next(error)
  }
}

export async function lockOrderForCapture(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  return holdCaptureResponse(res, next, (work) => withPaymentCaptureLock(req.scope, req.params.id, work))
}

export async function lockOrderForCollectionCapture(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  return holdCaptureResponse(res, next, (work) => withPaymentCollectionCaptureLock(req.scope, req.params.id, work))
}
