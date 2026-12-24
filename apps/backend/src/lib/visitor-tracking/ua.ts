// Device, browser and OS from the User-Agent (small and dependency free; the
// names only feed the dashboard's "devices" breakdown).

export type DeviceInfo = {
  device_type: "mobile" | "tablet" | "desktop"
  browser: string | null
  os: string | null
}

export function parseUserAgent(userAgent: string | null | undefined): DeviceInfo {
  const ua = userAgent ?? ""
  let device_type: DeviceInfo["device_type"] = "desktop"
  if (/ipad|tablet|kindle|silk|(android(?!.*mobile))/i.test(ua)) {
    device_type = "tablet"
  } else if (/mobi|iphone|ipod|android/i.test(ua)) {
    device_type = "mobile"
  }

  let browser: string | null = null
  if (/edg(e|a|ios)?\//i.test(ua)) browser = "Edge"
  else if (/opr\/|opera/i.test(ua)) browser = "Opera"
  else if (/samsungbrowser/i.test(ua)) browser = "Samsung Internet"
  else if (/vivaldi/i.test(ua)) browser = "Vivaldi"
  else if (/yabrowser/i.test(ua)) browser = "Yandex"
  else if (/firefox|fxios/i.test(ua)) browser = "Firefox"
  else if (/chrome|crios/i.test(ua)) browser = "Chrome"
  else if (/safari/i.test(ua)) browser = "Safari"

  let os: string | null = null
  if (/windows/i.test(ua)) os = "Windows"
  else if (/iphone|ipad|ipod/i.test(ua)) os = "iOS"
  else if (/android/i.test(ua)) os = "Android"
  else if (/mac os|macintosh/i.test(ua)) os = "macOS"
  else if (/cros/i.test(ua)) os = "ChromeOS"
  else if (/linux/i.test(ua)) os = "Linux"

  return { device_type, browser, os }
}
