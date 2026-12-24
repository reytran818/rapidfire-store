import { sdk } from "@lib/config"
import { HttpTypes } from "@medusajs/types"

export const getCategoryByHandle = async (categoryHandle: string[]) => {
  const handle = `${categoryHandle.join("/")}`

  const next = {
    tags: ["catalog:all", "categories"],
    revalidate: 300,
  }

  return sdk.client
    .fetch<HttpTypes.StoreProductCategoryListResponse>(
      `/store/product-categories`,
      {
        query: {
          fields:
            "id,name,handle,description,+metadata,*category_children,*parent_category",
          handle,
        },
        next,
        cache: "force-cache",
      }
    )
    .then(({ product_categories }) => product_categories[0])
}
