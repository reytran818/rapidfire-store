import path from "path"
import {
  buildFileModule,
  isBuildCommand,
  DEFAULT_PRODUCTION_UPLOADS_DIR,
  resolveFileModuleConfig,
  resolveFileProvider,
} from "../config"

const R2 = {
  FILE_PROVIDER: "s3",
  S3_ENDPOINT: "https://abc123.r2.cloudflarestorage.com",
  S3_BUCKET: "rapidfire-media",
  S3_ACCESS_KEY_ID: "key",
  S3_SECRET_ACCESS_KEY: "secret",
  S3_FILE_URL: "https://media.example.com/",
}
const PROD = { NODE_ENV: "production", MEDUSA_BACKEND_URL: "https://api.example.com" }

describe("file storage config", () => {
  describe("provider selection", () => {
    it("defaults to local outside production", () => {
      expect(resolveFileProvider({})).toBe("local")
      expect(resolveFileProvider({ NODE_ENV: "development" })).toBe("local")
    })

    it("requires an explicit provider in production", () => {
      expect(() => resolveFileProvider({ NODE_ENV: "production" })).toThrow(/FILE_PROVIDER is required/)
    })

    it("rejects unknown providers", () => {
      expect(() => resolveFileProvider({ FILE_PROVIDER: "gcs" })).toThrow(/not supported/)
    })
  })

  describe("s3 / Cloudflare R2", () => {
    it("builds the R2 options", () => {
      const cfg = resolveFileModuleConfig({ ...PROD, ...R2 })
      expect(cfg.resolve).toBe("@medusajs/medusa/file-s3")
      expect(cfg.options).toMatchObject({
        file_url: "https://media.example.com",
        endpoint: "https://abc123.r2.cloudflarestorage.com",
        region: "auto",
        bucket: "rapidfire-media",
        access_key_id: "key",
        secret_access_key: "secret",
        acl: false,
        additional_client_config: {
          forcePathStyle: true,
          requestChecksumCalculation: "WHEN_REQUIRED",
          responseChecksumValidation: "WHEN_REQUIRED",
        },
      })
    })

    it("lists every missing variable", () => {
      expect(() => resolveFileModuleConfig({ ...PROD, FILE_PROVIDER: "s3" })).toThrow(
        /S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_FILE_URL, S3_REGION/
      )
    })

    it("needs a region for plain AWS S3 (no endpoint)", () => {
      const { S3_ENDPOINT: _omit, ...aws } = R2
      expect(() => resolveFileModuleConfig({ ...PROD, ...aws })).toThrow(/S3_REGION/)
      const cfg = resolveFileModuleConfig({ ...PROD, ...aws, S3_REGION: "us-west-2" })
      expect(cfg.options).toMatchObject({ region: "us-west-2" })
      expect(cfg.options).not.toHaveProperty("endpoint")
    })

    it("rejects an endpoint that carries the bucket and a plain-http public URL in production", () => {
      expect(() =>
        resolveFileModuleConfig({ ...PROD, ...R2, S3_ENDPOINT: "https://abc123.r2.cloudflarestorage.com/rapidfire-media" })
      ).toThrow(/account endpoint only/)
      expect(() => resolveFileModuleConfig({ ...PROD, ...R2, S3_FILE_URL: "http://media.example.com" })).toThrow(/https/)
    })

    it("normalises the prefix", () => {
      expect(resolveFileModuleConfig({ ...PROD, ...R2, S3_PREFIX: "/uploads" }).options).toMatchObject({
        prefix: "uploads/",
      })
    })

    it("registers the provider under the file module", () => {
      const mod = buildFileModule({ ...PROD, ...R2 })
      expect(mod.resolve).toBe("@medusajs/medusa/file")
      expect(mod.options.providers[0]).toMatchObject({ resolve: "@medusajs/medusa/file-s3", id: "s3" })
    })
  })

  describe("local", () => {
    it("uses ./static and the dev backend URL in development", () => {
      const cfg = resolveFileModuleConfig({ MEDUSA_BACKEND_URL: "http://localhost:9100" }, "/work/apps/backend")
      expect(cfg.resolve).toBe("@medusajs/medusa/file-local")
      expect(cfg.options).toEqual({
        upload_dir: "/work/apps/backend/static",
        backend_url: "http://localhost:9100/static",
      })
    })

    it("never falls back to port 9000 in development", () => {
      const cfg = resolveFileModuleConfig({}, "/work/apps/backend")
      expect(cfg.options).toMatchObject({ backend_url: "http://localhost:9100/static" })
    })

    it("uses the persistent uploads dir in production", () => {
      const cfg = resolveFileModuleConfig({ ...PROD, FILE_PROVIDER: "local" }, "/srv/x/.medusa/server")
      expect(cfg.options).toEqual({
        upload_dir: DEFAULT_PRODUCTION_UPLOADS_DIR,
        private_upload_dir: `${DEFAULT_PRODUCTION_UPLOADS_DIR}-private`,
        backend_url: "https://api.example.com/static",
      })
    })

    it("refuses local storage in production unless FILE_PROVIDER=local is explicit", () => {
      expect(() => resolveFileModuleConfig(PROD)).toThrow(/FILE_PROVIDER is required/)
    })

    it("refuses an upload dir inside .medusa or a relative one in production", () => {
      const env = { ...PROD, FILE_PROVIDER: "local" }
      expect(() => resolveFileModuleConfig({ ...env, MEDUSA_UPLOADS_DIR: "/srv/x/.medusa/server/static" })).toThrow(/inside \.medusa/)
      expect(() => resolveFileModuleConfig({ ...env, MEDUSA_UPLOADS_DIR: "static" })).toThrow(/absolute/)
      expect(() => resolveFileModuleConfig({ ...env, MEDUSA_UPLOADS_DIR: "/srv/x/.medusa/../uploads" })).not.toThrow()
    })

    it("needs MEDUSA_BACKEND_URL in production, but not while `medusa build` runs (it builds with the URL empty)", () => {
      const env = { NODE_ENV: "production", FILE_PROVIDER: "local" }
      expect(() => resolveFileModuleConfig(env, "/x", false)).toThrow(/MEDUSA_BACKEND_URL/)
      expect(() => resolveFileModuleConfig(env, "/x", true)).not.toThrow()
      expect(isBuildCommand(["node", "medusa", "build"])).toBe(true)
      expect(isBuildCommand(["node", "medusa", "start"])).toBe(false)
    })

    it("resolves a relative dev dir against the cwd", () => {
      const cfg = resolveFileModuleConfig({ MEDUSA_UPLOADS_DIR: "tmp-uploads" }, "/work/apps/backend")
      expect((cfg.options as { upload_dir: string }).upload_dir).toBe(path.join("/work/apps/backend", "tmp-uploads"))
    })
  })
})
