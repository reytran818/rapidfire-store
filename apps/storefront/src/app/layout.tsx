import { getBaseURL } from "@lib/util/env"
import { HEAD_BOOT } from "@lib/util/head-boot"
import AgeGate from "@modules/layout/components/age-gate"
import TrackingBoot from "@modules/tracking/tracking-boot"
import ErrorBeacon from "@modules/monitoring/deferred-error-beacon"
import { SELF_HEAL_BOOT } from "@lib/pwa/self-heal"
import { getTrackingConfig } from "@lib/tracking/config"
import { Metadata, Viewport } from "next"
import "styles/fonts.css"
import "styles/globals.css"
import "styles/original/shell.css"
import "styles/original/catalog.css"
import "styles/original/product.css"
import "styles/original/bag-checkout.css"
import "styles/original/account.css"

// iOS launch screens: [pixel width, pixel height, device pixel ratio].
const SPLASH: [number, number, number][] = [
  [750, 1334, 2],
  [1125, 2436, 3],
  [828, 1792, 2],
  [1170, 2532, 3],
  [1179, 2556, 3],
  [1290, 2796, 3],
  [1536, 2048, 2],
]

// A verification token is a short opaque string; anything else is ignored (it ends up in the page head).
const token = (name: string) => {
  const v = (process.env[name] ?? "").trim()
  return /^[A-Za-z0-9_-]{8,100}$/.test(v) ? v : null
}
function verificationMetadata(): Pick<Metadata, "verification"> {
  const meta = token("META_DOMAIN_VERIFICATION")
  const google = token("GOOGLE_SITE_VERIFICATION")
  if (!meta && !google) return {}
  return {
    verification: {
      ...(google ? { google } : {}),
      ...(meta ? { other: { "facebook-domain-verification": meta } } : {}),
    },
  }
}

export const metadata: Metadata = {
  metadataBase: new URL(getBaseURL()),
  title: {
    default: "Rapid Fire | Premium cannabis, delivered",
    template: "%s | Rapid Fire",
  },
  description:
    "Shop premium flower, vapes, extracts, pre-rolls and edibles from Rapid Fire. Delivered to your door. 21+ only.",
  icons: {
    icon: [
      { url: "/brand/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon.ico" },
    ],
    apple: "/pwa/apple-touch-icon.png",
  },
  // Installed on an iPhone: standalone, black status bar over the black splash.
  appleWebApp: {
    capable: true,
    title: "Rapid Fire",
    statusBarStyle: "black-translucent",
    startupImage: SPLASH.map(([w, h, ratio]) => ({
      url: `/pwa/splash-${w}x${h}.png`,
      media: `(device-width: ${w / ratio}px) and (device-height: ${h / ratio}px) and (-webkit-device-pixel-ratio: ${ratio}) and (orientation: portrait)`,
    })),
  },
  formatDetection: { telephone: false },
  // Domain verification tags appear ONLY when the owner sets the value in the environment (never hard-coded):
  // META_DOMAIN_VERIFICATION (Meta Business domain verification), GOOGLE_SITE_VERIFICATION (Search Console).
  ...verificationMetadata(),
}

export const viewport: Viewport = {
  themeColor: "#FFFFFF",
  colorScheme: "light",
  // Lets env(safe-area-inset-*) report the notch and home indicator (tab bar, sheets).
  viewportFit: "cover",
}

export default function RootLayout(props: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: HEAD_BOOT }} />
        {/* Independent of the app bundle: after a deploy a page whose chunks are gone clears the worker and caches and reloads once. */}
        <script dangerouslySetInnerHTML={{ __html: SELF_HEAL_BOOT }} />
      </head>
      <body>
        <div id="rf-content">{props.children}</div>
        <AgeGate />
        {/* Visitor tracking and pixels: inert unless a TRACKING_ / pixel variable is set, and idle until the age gate is passed. */}
        <TrackingBoot config={getTrackingConfig()} />
        {/* Error beacon: rendered only when CLIENT_ERROR_REPORTING=true (default off); first-party, scrubbed. */}
        {process.env.CLIENT_ERROR_REPORTING === "true" && <ErrorBeacon />}
      </body>
    </html>
  )
}
