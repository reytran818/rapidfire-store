/**
 * Base URL of the Medusa backend. Required in production. In development it
 * falls back to this project's backend port (9100). It must never point at
 * port 9000, which belongs to an unrelated project on the development machine.
 */
export const getBackendUrl = (): string => {
  const url = process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL
  if (url) return url
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "NEXT_PUBLIC_MEDUSA_BACKEND_URL is not set. Set it to the Medusa backend URL."
    )
  }
  return "http://localhost:9100"
}

/**
 * The backend URL for THIS runtime. In the browser it is the public URL. On the
 * Next server it is `MEDUSA_BACKEND_URL_INTERNAL` (server-only, no NEXT_PUBLIC
 * prefix) when set, else `MEDUSA_BACKEND_URL`, else the public URL. In
 * production it stays unset: the public API host resolves to the box's own
 * nginx (deploy LOCAL_API_HOSTS=1), which rate-limits /auth per shopper and
 * passes this server's `x-forwarded-for` (search, suggest, auth, placeOrder)
 * on to Medusa because the caller is loopback. Pointing it straight at
 * http://127.0.0.1:9000 would skip nginx's login and reset limits.
 */
export const getRuntimeBackendUrl = (): string =>
  typeof window === "undefined"
    ? process.env.MEDUSA_BACKEND_URL_INTERNAL ||
      process.env.MEDUSA_BACKEND_URL ||
      getBackendUrl()
    : getBackendUrl()
