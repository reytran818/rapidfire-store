import type { AuthenticatedMedusaRequest, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { isUniqueViolation } from "../../../lib/affiliate/errors"
import { parseOrThrow } from "../../../lib/affiliate/http"
import { summariseRatings } from "../../../lib/reviews/aggregate"
import { screenReview } from "../../../lib/reviews/compliance"
import { evaluateEligibility } from "../../../lib/reviews/eligibility"
import { MAX_PENDING_PER_CUSTOMER, countsTowardPendingLimit, toPublicReview, validateReviewInput } from "../../../lib/reviews/moderation"
import { ANONYMOUS_NAME, reviewerDisplayName } from "../../../lib/reviews/display-name"
import { loadCustomerName, loadCustomerOrders, loadProductBrief, reviewService } from "../../../lib/reviews/service"
import { CreateReviewSchema } from "../../../lib/reviews/validators"

// GET /store/reviews?product_id=&limit=&offset=
// Approved reviews of one product, newest first, plus the rating summary. Only approved reviews are ever returned,
// and only rating, text, display name (first name + last initial) and date: no customer or order id.
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const productId = typeof req.query.product_id === "string" ? req.query.product_id.trim() : ""
  if (!productId || productId.length > 100) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, "product_id is required")
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50)
  const offset = Math.max(Number(req.query.offset) || 0, 0)
  const service = reviewService(req.scope)

  const ratings = await service.listReviews({ product_id: productId, status: "approved" }, { select: ["rating"], take: 10000 })
  const rows = await service.listReviews(
    { product_id: productId, status: "approved" },
    { take: limit, skip: offset, order: { created_at: "DESC" } }
  )
  res.setHeader("Cache-Control", "public, max-age=30")
  res.json({
    summary: summariseRatings(ratings.map((r) => r.rating)),
    reviews: rows.map((r) => toPublicReview(r as never)),
    limit,
    offset,
  })
}

// POST /store/reviews  (signed-in customer)
// Creates a PENDING review. Eligibility is decided here from the customer's own orders (never from the client).
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const customerId = req.auth_context?.actor_id
  if (!customerId) {
    throw new MedusaError(MedusaError.Types.UNAUTHORIZED, "Sign in to write a review.")
  }
  const body = parseOrThrow(CreateReviewSchema, req.body)
  const input = validateReviewInput(body)
  if (!input.ok) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, input.message, "shopper_refusal")
  }

  const service = reviewService(req.scope)
  const existing = await service.listReviews({ product_id: body.product_id, customer_id: customerId }, { select: ["id"], take: 1 })
  // Only reviews still waiting for a first decision count: one pulled back by reports must not block the customer.
  const pending = (await service.listReviews({ customer_id: customerId, status: "pending" }, { select: ["id", "status", "moderated_at"], take: 100 })).filter(
    (r) => countsTowardPendingLimit(r as never)
  )
  if (pending.length >= MAX_PENDING_PER_CUSTOMER) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "You have reviews waiting to be read. Please wait until they are published.", "shopper_refusal")
  }

  const orders = await loadCustomerOrders(req.scope, customerId)
  const eligibility = evaluateEligibility({ productId: body.product_id, orders, alreadyReviewed: existing.length > 0 })
  if (!eligibility.eligible || !eligibility.order_id) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      eligibility.reason === "already_reviewed"
        ? "You have already reviewed this product."
        : "Only customers with a paid order for this product can review it.",
      "shopper_refusal"
    )
  }

  const [product, name] = await Promise.all([loadProductBrief(req.scope, body.product_id), loadCustomerName(req.scope, customerId)])
  if (!product) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Product not found")
  }
  const screening = screenReview({ title: input.value.title, body: input.value.body })

  try {
    const review = await service.createReviews({
      product_id: product.id,
      product_title: product.title,
      product_handle: product.handle,
      customer_id: customerId,
      order_id: eligibility.order_id,
      rating: input.value.rating,
      title: input.value.title,
      body: input.value.body,
      display_name: body.anonymous === true ? ANONYMOUS_NAME : reviewerDisplayName(name.first, name.last),
      status: "pending",
      screening: screening as never,
    })
    res.status(201).json({
      review: { id: review.id, status: "pending" },
      message: "Thank you. Your review will appear after our team has read it.",
    })
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "You have already reviewed this product.", "shopper_refusal")
    }
    throw error
  }
}
