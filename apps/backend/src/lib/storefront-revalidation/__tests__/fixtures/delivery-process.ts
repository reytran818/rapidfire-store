import { createDeliveryQueue } from "../../queue"

// Child process used only by the Redis integration regression.
const queue = createDeliveryQueue(process.env.REVALIDATION_TEST_REDIS!, {
  name: process.env.REVALIDATION_TEST_QUEUE,
  delayMs: 50,
  retryMs: 100,
})
let failing = true
void queue.start(async (events) => {
  const shouldFail = failing
  process.send?.({ type: "delivery", ids: events.map((event) => event.id), failing: shouldFail, pid: process.pid })
  // Keep delivery busy while the parent proves commerce subscribers are already free.
  await new Promise((resolve) => setTimeout(resolve, 200))
  if (shouldFail) throw new Error("unavailable")
}, () => undefined).then(() => process.send?.({ type: "ready" }))
process.on("message", (message) => {
  if (message === "recover") failing = false
  if (message === "stop") void queue.close().then(() => process.exit(0))
})
