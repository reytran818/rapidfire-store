// Shared by Next startup validation and Edge redirect matching.
/** @type {string | undefined} */
let configuredValue
/** @type {string | null} */
let configuredHostname = null
/** @param {string | undefined} value @returns {string | null} */
function canonicalHostname(value) {
  if (!value?.trim()) return null
  if (value === configuredValue) return configuredHostname
  const host = value.trim().toLowerCase()
  const invalid = () => new Error("CANONICAL_HOST must be a valid hostname without scheme, path or port")
  if (!/^(?=.{1,253}$)[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?)+$/.test(host) || host.split(".").some((label) => label.length > 63)) {
    throw invalid()
  }
  try {
    // WHATWG parsing also canonicalizes short, octal and hexadecimal IPv4 forms.
    // Use exactly this hostname for both comparison and Location construction.
    const hostname = new URL(`https://${host}`).hostname
    configuredValue = value
    configuredHostname = hostname
    return hostname
  } catch {
    throw invalid()
  }
}

module.exports = { canonicalHostname }
