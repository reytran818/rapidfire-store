import fs from "node:fs"
import path from "node:path"

const { hasRemoteMatch } = require("next/dist/shared/lib/match-remote-pattern")
const { imageRemotePatterns } = require("../image-hosts")

const server = {
  NODE_ENV: "production",
  NEXT_PUBLIC_MEDUSA_BACKEND_URL: "https://api.example.com",
  MEDUSA_CLOUD_S3_HOSTNAME: "media.example.com",
  MEDUSA_CLOUD_S3_PATHNAME: "/products/**",
}

type Env = Record<string, string | undefined>

/** Asks Next's own matcher, the check /_next/image runs before it fetches anything. */
const allowed = (env: Env, url: string): boolean => hasRemoteMatch([], imageRemotePatterns(env), new URL(url))

describe("image optimiser hosts", () => {
  it("serves the store's own photo hosts on a server", () => {
    expect(allowed(server, "https://media.example.com/products/jar.webp")).toBe(true)
    expect(allowed(server, "https://media.example.com/products/legacy/jar.webp")).toBe(true)
    expect(allowed(server, "https://cdn.rapidfirenow.com/uploads/jar.webp")).toBe(true)
  })

  it("never fetches from somebody else's bucket", () => {
    expect(allowed(server, "https://someone-else.s3.amazonaws.com/picture.png")).toBe(false)
    expect(allowed(server, "https://someone-else.s3.us-west-2.amazonaws.com/picture.png")).toBe(false)
    expect(allowed(server, "https://medusa-public-images.s3.eu-west-1.amazonaws.com/tee-black-front.png")).toBe(false)
    expect(allowed(server, "https://media.example.com/private/picture.png")).toBe(false)
    expect(allowed(server, "https://example.org/picture.png")).toBe(false)
  })

  it("never reaches the server's own ports in production", () => {
    for (const url of ["http://localhost/a.png", "http://localhost:9000/static/a.png", "http://127.0.0.1:9000/a.png"]) {
      expect(allowed(server, url)).toBe(false)
    }
    for (const backend of [undefined, "not a url", "https://localhost.example.com", "https://10.example.com", "https://api.local.example.com", "https://8.8.8.8", "https://172.32.0.1"]) {
      expect(allowed({ ...server, NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend }, "http://localhost:9000/a.png")).toBe(false)
    }
  })

  it("keeps local photos and the sample catalog working in development", () => {
    const sample = "https://medusa-public-images.s3.eu-west-1.amazonaws.com/tee-black-front.png"
    const environments: Env[] = [
      { NODE_ENV: "development" },
      { NODE_ENV: "development", NEXT_PUBLIC_MEDUSA_BACKEND_URL: "http://192.168.1.20:9100" },
      // A production build on this machine, also when a phone on the same network opens it.
      ...["http://localhost:9100", "http://127.0.0.1:12030", "http://192.168.1.20:9100", "http://10.0.0.7:9100", "http://172.16.4.2:9100", "http://studio.local:9100"].map(
        (backend) => ({ NODE_ENV: "production", NEXT_PUBLIC_MEDUSA_BACKEND_URL: backend })
      ),
    ]
    for (const env of environments) {
      expect(allowed(env, "http://localhost:9100/static/a.webp")).toBe(true)
      expect(allowed(env, "http://localhost:12190/a.webp")).toBe(true)
      expect(allowed(env, sample)).toBe(true)
      expect(allowed(env, "https://someone-else.s3.eu-west-1.amazonaws.com/a.png")).toBe(false)
    }
  })

  it("the sample catalog's photos all come from the one host allowed for it", () => {
    const seed = fs.readFileSync(path.join(__dirname, "../../backend/src/scripts/seed-demo-products.ts"), "utf8")
    const photos = Array.from(seed.matchAll(/'(https:\/\/[^']+\.png)'/g), (m) => m[1])
    expect(photos.length).toBeGreaterThan(0)
    for (const url of photos) expect(allowed({ NODE_ENV: "development" }, url)).toBe(true)
  })

  it("leaves the storage host out until it is set", () => {
    expect(allowed({ ...server, MEDUSA_CLOUD_S3_HOSTNAME: "" }, "https://media.example.com/products/jar.webp")).toBe(false)
    expect(allowed({ ...server, MEDUSA_CLOUD_S3_HOSTNAME: undefined, MEDUSA_CLOUD_S3_PATHNAME: undefined }, "https://media.example.com/a.webp")).toBe(false)
  })

  it.each(["*.s3.amazonaws.com", "**", "!media.example.com", "{a,b}.example.com", "https://media.example.com", "media.example.com/", "media.example.com:443", "Media.Example.com", " media.example.com", "media"])(
    "stops the build for the storage host %p",
    (hostname) => {
      expect(() => imageRemotePatterns({ ...server, MEDUSA_CLOUD_S3_HOSTNAME: hostname })).toThrow(/MEDUSA_CLOUD_S3_HOSTNAME must be one host name/)
    }
  )

  it.each([undefined, "", "products/**", "/products", "/products/", "/products/*", "/**/private", "/pro*/**", "/products/** "])(
    "stops the build for the storage folder %p",
    (pathname) => {
      expect(() => imageRemotePatterns({ ...server, MEDUSA_CLOUD_S3_PATHNAME: pathname })).toThrow(/MEDUSA_CLOUD_S3_PATHNAME must name the photo folder/)
    }
  )

  it("is the only list next.config.js gives the optimiser", () => {
    const saved = process.env
    process.env = { ...saved, ...server, NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_test" } as NodeJS.ProcessEnv
    try {
      jest.isolateModules(() => {
        const { images } = require("../next.config.js")
        expect(images.remotePatterns).toEqual(imageRemotePatterns(server))
        expect(images.remotePatterns).toHaveLength(2)
        // The other ways to let a host or an SVG in.
        expect(images).not.toHaveProperty("domains")
        expect(images).not.toHaveProperty("dangerouslyAllowSVG")
        expect(images).not.toHaveProperty("dangerouslyAllowLocalIP")
      })
    } finally {
      process.env = saved
    }
  })

  it("accepts the folders the server setup writes", () => {
    for (const pathname of ["/**", "/static/**", "/demo-api/images/**"]) {
      expect(imageRemotePatterns({ ...server, MEDUSA_CLOUD_S3_PATHNAME: pathname })).toContainEqual({ protocol: "https", hostname: "media.example.com", pathname })
    }
  })
})
