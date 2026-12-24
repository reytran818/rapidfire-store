import { fork, type ChildProcess } from "node:child_process"
import path from "node:path"
import { Queue } from "bullmq"
import { createDeliveryQueue, REVALIDATION_QUEUE } from "../queue"
import subscriber from "../../../subscribers/storefront-revalidation"

// Explicit opt-in, always the lane's Redis. Never read REDIS_URL for this test.
const redisUrl = process.env.REVALIDATION_TEST_REDIS
const integration = redisUrl ? it : it.skip
integration("persists quick enqueues across two processes while delivery fails and later retries", async () => {
  const name = `revalidation-test-${process.pid}`
  const url = new URL(redisUrl!)
  if (url.hostname !== "127.0.0.1" || url.port !== "12990" || url.pathname !== "/2") throw new Error("Test Redis must be lane-local")
  const producer = createDeliveryQueue(redisUrl!, { name, delayMs: 50, retryMs: 1000 })
  const observer = new Queue(name, { connection: { host: "127.0.0.1", port: 12990, db: 2 } })
  const children: ChildProcess[] = []
  const deliveries: { ids: string[]; failing: boolean; pid: number }[] = []
  const originalSecret = process.env.REVALIDATE_SECRET
  const originalTarget = process.env.STOREFRONT_REVALIDATE_URL
  try {
    await producer.ready()
    // Enqueue before either worker exists, then close the producer: jobs must survive its lifetime.
    process.env.REVALIDATE_SECRET = "test-secret-with-at-least-thirty-two-characters"
    process.env.STOREFRONT_REVALIDATE_URL = "https://example.com/api/revalidate"
    const container = { resolve: (key: string) => key === REVALIDATION_QUEUE ? producer : { warn: () => undefined } }
    const started = performance.now()
    await subscriber({ event: { name: "product.updated", data: { id: ["prod_a", "prod_b"] } }, container } as never)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(await observer.getWaitingCount()).toBe(2)
    await producer.close()
    for (let i = 0; i < 2; i++) {
      const child = fork(path.join(__dirname, "fixtures/delivery-process.ts"), [], {
        execArgv: ["-r", "ts-node/register/transpile-only"],
        env: { ...process.env, REVALIDATION_TEST_QUEUE: name }, stdio: ["ignore", "ignore", "ignore", "ipc"],
      })
      children.push(child)
      child.on("message", (message: { type: string; ids: string[]; failing: boolean; pid: number }) => {
        if (message.type === "delivery") deliveries.push(message)
      })
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Delivery process did not start")), 10000)
        child.on("message", (message: { type: string }) => { if (message.type === "ready") { clearTimeout(timer); resolve() } })
        child.on("error", reject)
      })
    }
    const secondProducer = createDeliveryQueue(redisUrl!, { name })
    try {
      const container = { resolve: (key: string) => key === REVALIDATION_QUEUE ? secondProducer : { warn: () => undefined } }
      const started = performance.now()
      await subscriber({ event: { name: "pricing.price.updated", data: { id: Array.from({ length: 100 }, (_, i) => `price_${i}`) } }, container } as never)
      expect(performance.now() - started).toBeLessThan(1000)
      const deadline = Date.now() + 10000
      while ((!deliveries.some((delivery) => delivery.failing && delivery.ids.includes("price_0")) || new Set(deliveries.map((delivery) => delivery.pid)).size < 2) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
      expect(deliveries.some((delivery) => delivery.failing)).toBe(true)
      expect(new Set(deliveries.map((delivery) => delivery.pid)).size).toBe(2)
      for (const child of children) child.send("recover")
      while (Date.now() < deadline) {
        const counts = await observer.getJobCounts("waiting", "active", "delayed")
        if (counts.waiting + counts.active + counts.delayed === 0) break
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(await observer.getJobCounts("waiting", "active", "delayed", "failed")).toMatchObject({ waiting: 0, active: 0, delayed: 0, failed: 0 })
      expect(deliveries.some((delivery) => !delivery.failing && delivery.ids.some((id) => id.startsWith("price_")))).toBe(true)
    } finally { await secondProducer.close() }
  } finally {
    for (const child of children) {
      if (child.exitCode === null) {
        child.send("stop")
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { child.kill("SIGTERM"); resolve() }, 2000)
          child.once("exit", () => { clearTimeout(timer); resolve() })
        })
      }
    }
    await producer.close().catch(() => undefined)
    await observer.obliterate({ force: true })
    await observer.close()
    if (originalSecret === undefined) delete process.env.REVALIDATE_SECRET
    else process.env.REVALIDATE_SECRET = originalSecret
    if (originalTarget === undefined) delete process.env.STOREFRONT_REVALIDATE_URL
    else process.env.STOREFRONT_REVALIDATE_URL = originalTarget
  }
}, 30000)
