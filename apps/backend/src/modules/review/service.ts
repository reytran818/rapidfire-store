import { MedusaService } from "@medusajs/framework/utils"
import Review from "./models/review"
import ReviewReport from "./models/review-report"
import Testimonial from "./models/testimonial"

class ReviewModuleService extends MedusaService({ Review, ReviewReport, Testimonial }) {}

export default ReviewModuleService
