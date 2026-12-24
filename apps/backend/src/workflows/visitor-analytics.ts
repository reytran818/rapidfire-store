import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import type VisitorTrackingModuleService from "../modules/visitor-tracking/service"
import { VISITOR_TRACKING_MODULE } from "../modules/visitor-tracking"
import type { AnalyticsQuery } from "../lib/visitor-tracking/analytics/range"

const readVisitorAnalyticsStep = createStep("read-visitor-analytics", async (input: AnalyticsQuery, { container }) => {
  const service = container.resolve<VisitorTrackingModuleService>(VISITOR_TRACKING_MODULE)
  return new StepResponse(await service.analyticsReport(input))
})

// Aggregate reads have no durable workflow payload, side effects or compensation.
export const visitorAnalyticsWorkflow = createWorkflow(
  { name: "visitor-analytics", store: false },
  (input: AnalyticsQuery) => new WorkflowResponse(readVisitorAnalyticsStep(input))
)
