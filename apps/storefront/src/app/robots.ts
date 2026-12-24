import { buildRobots } from "@lib/seo/robots"
import type { MetadataRoute } from "next"

// /robots.txt: the catalog is allowed, personal and payment routes and the API are not (lib/seo/robots.ts).
export default function robots(): MetadataRoute.Robots {
  return buildRobots()
}
