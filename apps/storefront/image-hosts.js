// Hosts the image optimiser (/_next/image) may fetch from (required by next.config.js, unit tested in
// __tests__/image-hosts.unit.spec.ts).
//
// Anyone can ask the optimiser for any address this list allows, and the store's own server then downloads, resizes and
// caches the answer. So the list names only this store's image hosts:
//   - the file storage host (MEDUSA_CLOUD_S3_HOSTNAME with MEDUSA_CLOUD_S3_PATHNAME), once the host is set
//   - cdn.rapidfirenow.com, the image CDN in front of the old uploads, until no product uses it (docs/image-migration.md)
//   - in development only: localhost, and the one bucket the sample catalog's photos come from. On a server, localhost
//     would let a stranger point the optimiser at the server's own ports.
// Never a wildcard over a shared provider (`*.s3.amazonaws.com` and the like): every customer of that provider could then
// have pictures of their choice processed by, and served from, this store. storageHost() refuses one in the settings too.

// Photos of `seed-demo-products.ts` (apps/backend/src/scripts), Medusa's own public bucket.
const SAMPLE_CATALOG_HOST = "medusa-public-images.s3.eu-west-1.amazonaws.com"

const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const PATH_PATTERN = /^\/(?:[\w.-]+\/)*\*\*$/

// This machine or its private network (a phone test): addresses no public store can have as its backend.
const DEVELOPMENT_BACKEND =
  /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|[a-z0-9-]+\.local)$/i

/** True in `next dev`, and for a production build whose backend is on this machine or its private network. */
function isDevelopment(env) {
  if (env.NODE_ENV !== "production") return true
  try {
    return DEVELOPMENT_BACKEND.test(new URL(env.NEXT_PUBLIC_MEDUSA_BACKEND_URL).hostname)
  } catch {
    return false
  }
}

/**
 * The file storage host from the settings, or null while none is set. A value that is not one plain host name with a
 * folder pattern stops the build: it would either open the optimiser to other people's pictures or hide every photo.
 */
function storageHost(env) {
  const hostname = env.MEDUSA_CLOUD_S3_HOSTNAME
  const pathname = env.MEDUSA_CLOUD_S3_PATHNAME
  if (!hostname) return null
  if (!HOST_NAME.test(hostname)) {
    throw new Error(
      `MEDUSA_CLOUD_S3_HOSTNAME must be one host name in lower case, such as media.example.com (no https://, slash, port, space or *). Got "${hostname}".`
    )
  }
  if (!PATH_PATTERN.test(pathname || "")) {
    throw new Error(
      `MEDUSA_CLOUD_S3_PATHNAME must name the photo folder and end in /**, such as /static/** or /** for the whole host. Got "${pathname || ""}".`
    )
  }
  return { protocol: "https", hostname, pathname }
}

function imageRemotePatterns(env = process.env) {
  const patterns = [{ protocol: "https", hostname: "cdn.rapidfirenow.com" }]
  const storage = storageHost(env)
  if (storage) patterns.push(storage)
  if (isDevelopment(env)) {
    patterns.push({ protocol: "http", hostname: "localhost" }, { protocol: "https", hostname: SAMPLE_CATALOG_HOST })
  }
  return patterns
}

module.exports = { imageRemotePatterns }
