import type { MedusaContainer } from "@medusajs/framework/types"
import { asFunction } from "@medusajs/framework/awilix"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { createDeliveryQueue, REVALIDATION_QUEUE, type DeliveryQueue } from "./queue"
import { deliverCatalogChange } from "./deliver"
import type { GraphQuery } from "./resolve"

export function configureDeliveryQueue(container: MedusaContainer): DeliveryQueue | undefined {
  const secret = process.env.REVALIDATE_SECRET
  const target = process.env.STOREFRONT_REVALIDATE_URL
  if (!secret || secret.length < 32 || !target) return
  // Scripts and migration commands do not run delivery workers.
  if (process.argv.slice(2).some((arg) => arg === "exec" || arg.startsWith("db:") || arg === "user" || arg === "build")) return
  const redisUrl = process.env.REDIS_URL
  if (!redisUrl) throw new Error("REDIS_URL is required for storefront revalidation")
  if (container.hasRegistration(REVALIDATION_QUEUE)) return container.resolve<DeliveryQueue>(REVALIDATION_QUEUE)
  const queue = createDeliveryQueue(redisUrl)
  container.register(REVALIDATION_QUEUE, asFunction(() => queue).singleton().disposer((value) => value.close()))
  // Resolve once so container.dispose closes the producer and workers on shutdown.
  container.resolve(REVALIDATION_QUEUE)
  return queue
}

export default async function startStorefrontRevalidation(container: MedusaContainer): Promise<void> {
  const queue = configureDeliveryQueue(container)
  if (!queue) return
  await queue.ready()
  const secret = process.env.REVALIDATE_SECRET!
  const target = process.env.STOREFRONT_REVALIDATE_URL!
  if (process.env.MEDUSA_WORKER_MODE === "server") return
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  await queue.start((events) => deliverCatalogChange(
    container.resolve(ContainerRegistrationKeys.QUERY) as unknown as GraphQuery,
    events, target, secret
  ), (message) => logger.warn(message))
}
