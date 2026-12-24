import { defineLink } from "@medusajs/framework/utils"
import ProductModule from "@medusajs/medusa/product"
import StrainModule from "../modules/strain"

export default defineLink(
  ProductModule.linkable.product,
  StrainModule.linkable.strainProfile
)
