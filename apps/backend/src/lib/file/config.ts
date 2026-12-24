import path from "path"
import { MedusaError } from "@medusajs/framework/utils"

// File storage configuration, read from the environment. Kept free of Medusa runtime imports (other
// than MedusaError) so medusa-config.ts and the unit tests share one definition. No network calls and
// no file system access happen here: the providers only touch their storage when a file is uploaded.
//
//   FILE_PROVIDER         s3 | local
//                         unset: "local" outside production, a startup error in production
//
//   FILE_PROVIDER=s3 (Cloudflare R2 or any S3-compatible store; Medusa's @medusajs/medusa/file-s3)
//     S3_ENDPOINT           https://<account>.r2.cloudflarestorage.com (empty = AWS S3)
//     S3_REGION             "auto" for R2 (the default when S3_ENDPOINT is set); required for AWS S3
//     S3_BUCKET             bucket name
//     S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY   an R2 API token scoped to that bucket (Object Read & Write)
//     S3_FILE_URL           PUBLIC base URL of the bucket (r2.dev URL or custom domain, no trailing slash);
//                           stored in product images, so changing it later means rewriting those URLs
//     S3_PREFIX             optional key prefix, e.g. "uploads/"
//
//   FILE_PROVIDER=local (Medusa's @medusajs/medusa/file-local)
//     MEDUSA_UPLOADS_DIR    upload folder. Development default: ./static (served by Medusa at /static).
//                           Production default: /var/lib/rapidfire-medusa/uploads (served by nginx at /static)
//     MEDUSA_BACKEND_URL    public origin of the backend; file URLs are <MEDUSA_BACKEND_URL>/static/<key>

export type FileEnv = Record<string, string | undefined>
export type FileProviderName = "s3" | "local"

export const DEFAULT_PRODUCTION_UPLOADS_DIR = "/var/lib/rapidfire-medusa/uploads"
const DEFAULT_DEV_BACKEND_URL = "http://localhost:9100"

/**
 * `medusa build` evaluates medusa-config.ts too, and deploy-medusa.sh deliberately builds with
 * MEDUSA_BACKEND_URL empty (the admin bundle then uses a relative API URL). The compiled config
 * is evaluated again with the real environment at start-up, so only the build skips the URL check.
 */
export function isBuildCommand(argv: string[] = process.argv): boolean {
  return argv.slice(2).includes("build")
}

export type FileModuleConfig =
  | {
      provider: "s3"
      resolve: "@medusajs/medusa/file-s3"
      id: "s3"
      options: Record<string, unknown>
    }
  | {
      provider: "local"
      resolve: "@medusajs/medusa/file-local"
      id: "local"
      options: { upload_dir: string; private_upload_dir?: string; backend_url: string }
    }

function fail(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message)
}

function clean(value: string | undefined): string {
  return (value ?? "").trim()
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "")
}

function parseUrl(name: string, value: string, production: boolean): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    fail(`${name} must be an absolute URL (got "${value}").`)
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && !production)) {
    fail(`${name} must be an https:// URL${production ? "" : " (http:// is allowed outside production)"}.`)
  }
  return url
}

/** True when a path has a `.medusa` segment: the build output, which `medusa build` deletes on every deploy. */
function isInsideBuildOutput(resolved: string): boolean {
  return resolved.split(path.sep).includes(".medusa")
}

export function resolveFileProvider(env: FileEnv = process.env): FileProviderName {
  const raw = clean(env.FILE_PROVIDER).toLowerCase()
  const production = env.NODE_ENV === "production"
  if (!raw) {
    if (production) {
      fail(
        "FILE_PROVIDER is required when NODE_ENV=production. Set it to s3 (Cloudflare R2 / S3, recommended: " +
          "needs S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_FILE_URL) or to local " +
          "(files on this server in MEDUSA_UPLOADS_DIR, served by nginx at /static and included in the backup)."
      )
    }
    return "local"
  }
  if (raw !== "s3" && raw !== "local") {
    fail(`FILE_PROVIDER "${raw}" is not supported. Use s3 or local.`)
  }
  return raw
}

function s3Config(env: FileEnv, production: boolean): FileModuleConfig {
  const endpointRaw = clean(env.S3_ENDPOINT)
  const bucket = clean(env.S3_BUCKET)
  const accessKeyId = clean(env.S3_ACCESS_KEY_ID)
  const secretAccessKey = clean(env.S3_SECRET_ACCESS_KEY)
  const fileUrlRaw = clean(env.S3_FILE_URL)
  const region = clean(env.S3_REGION) || (endpointRaw ? "auto" : "")

  const missing = [
    !bucket && "S3_BUCKET",
    !accessKeyId && "S3_ACCESS_KEY_ID",
    !secretAccessKey && "S3_SECRET_ACCESS_KEY",
    !fileUrlRaw && "S3_FILE_URL",
    !region && "S3_REGION (or S3_ENDPOINT)",
  ].filter(Boolean)
  if (missing.length) {
    fail(`FILE_PROVIDER=s3 needs ${missing.join(", ")}. See deploy/env/medusa.env.example.`)
  }

  let endpoint: string | undefined
  if (endpointRaw) {
    const url = parseUrl("S3_ENDPOINT", endpointRaw, production)
    if (url.pathname.replace(/\//g, "") !== "") {
      fail(
        "S3_ENDPOINT must be the account endpoint only (https://<account>.r2.cloudflarestorage.com), " +
          "without the bucket name or a path; the bucket goes in S3_BUCKET."
      )
    }
    endpoint = stripTrailingSlashes(url.origin)
  }

  // The provider builds public URLs as `${file_url}/${key}`: no trailing slash.
  const fileUrl = stripTrailingSlashes(parseUrl("S3_FILE_URL", fileUrlRaw, production).href)

  const prefixRaw = clean(env.S3_PREFIX).replace(/^\/+/, "")
  const prefix = prefixRaw && !prefixRaw.endsWith("/") ? `${prefixRaw}/` : prefixRaw

  return {
    provider: "s3",
    resolve: "@medusajs/medusa/file-s3",
    id: "s3",
    options: {
      file_url: fileUrl,
      access_key_id: accessKeyId,
      secret_access_key: secretAccessKey,
      region,
      bucket,
      ...(endpoint ? { endpoint } : {}),
      ...(prefix ? { prefix } : {}),
      // Long-lived, immutable objects: every upload gets a unique ULID key.
      cache_control: "public, max-age=31536000, immutable",
      // R2 has no object ACLs: omit the ACL header (public access comes from the bucket's public
      // domain). Harmless on an S3 bucket that uses a bucket policy / BucketOwnerEnforced.
      acl: false,
      additional_client_config: {
        // R2 and most S3-compatible stores accept path-style requests on the account endpoint.
        forcePathStyle: true,
        // AWS SDK v3 adds CRC32 checksums to every request by default, which R2 rejects.
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
      },
    },
  }
}

function localConfig(env: FileEnv, production: boolean, cwd: string, building: boolean): FileModuleConfig {
  const explicit = clean(env.MEDUSA_UPLOADS_DIR)

  if (production) {
    // The explicit opt-in is enforced by resolveFileProvider (FILE_PROVIDER must be set in production).
    const dir = explicit || DEFAULT_PRODUCTION_UPLOADS_DIR
    if (!path.isAbsolute(dir)) {
      fail(
        `MEDUSA_UPLOADS_DIR must be an absolute path in production (got "${dir}"): a relative path resolves ` +
          "inside the .medusa build output, which `medusa build` deletes on every deploy."
      )
    }
    const resolved = path.resolve(dir)
    if (isInsideBuildOutput(resolved)) {
      fail(`MEDUSA_UPLOADS_DIR (${resolved}) is inside .medusa; use a folder outside the build output, e.g. ${DEFAULT_PRODUCTION_UPLOADS_DIR}.`)
    }
    const backendRaw = clean(env.MEDUSA_BACKEND_URL) || (building ? "https://build.invalid" : "")
    if (!backendRaw) {
      fail("FILE_PROVIDER=local needs MEDUSA_BACKEND_URL (public https origin of the backend): file URLs are built from it.")
    }
    const backend = parseUrl("MEDUSA_BACKEND_URL", backendRaw, true)
    return {
      provider: "local",
      resolve: "@medusajs/medusa/file-local",
      id: "local",
      options: {
        upload_dir: resolved,
        // Private files (admin exports) must not land in the public folder nginx serves.
        private_upload_dir: `${resolved}-private`,
        backend_url: `${stripTrailingSlashes(backend.origin)}${stripTrailingSlashes(backend.pathname)}/static`,
      },
    }
  }

  // Development / test: the default is ./static under the backend, which Medusa itself serves at /static.
  const uploadDir = path.resolve(cwd, explicit || "static")
  const backendRaw = clean(env.MEDUSA_BACKEND_URL) || DEFAULT_DEV_BACKEND_URL
  const backend = parseUrl("MEDUSA_BACKEND_URL", backendRaw, false)
  return {
    provider: "local",
    resolve: "@medusajs/medusa/file-local",
    id: "local",
    options: {
      upload_dir: uploadDir,
      backend_url: `${stripTrailingSlashes(backend.origin)}${stripTrailingSlashes(backend.pathname)}/static`,
    },
  }
}

export function resolveFileModuleConfig(
  env: FileEnv = process.env,
  cwd: string = process.cwd(),
  building: boolean = isBuildCommand()
): FileModuleConfig {
  const production = env.NODE_ENV === "production"
  const provider = resolveFileProvider(env)
  return provider === "s3" ? s3Config(env, production) : localConfig(env, production, cwd, building)
}

/** The File module entry for medusa-config.ts `modules`. */
export function buildFileModule(
  env: FileEnv = process.env,
  cwd: string = process.cwd(),
  building: boolean = isBuildCommand()
) {
  const { resolve, id, options } = resolveFileModuleConfig(env, cwd, building)
  return {
    resolve: "@medusajs/medusa/file",
    options: { providers: [{ resolve, id, options }] },
  }
}
