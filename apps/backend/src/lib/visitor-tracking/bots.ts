// Bot and tool detection from the User-Agent. Conservative on the "human" side:
// an empty or very short agent is dropped, real browser agents pass. Headless
// Chrome identifies itself ("HeadlessChrome") and is treated as a bot; test
// runs set a normal user agent explicitly.

const BOT_PATTERN = new RegExp(
  [
    "bot\\b",
    "bot/",
    "bots?[-_ ]",
    "crawl",
    "spider",
    "slurp",
    "scrape",
    "headless",
    "phantomjs",
    "lighthouse",
    "chrome-lighthouse",
    "pagespeed",
    "gtmetrix",
    "pingdom",
    "uptime",
    "monitor",
    "datadog",
    "newrelic",
    "statuscake",
    "curl/",
    "wget/",
    "python-requests",
    "python-urllib",
    "aiohttp",
    "httpx",
    "axios/",
    "node-fetch",
    "undici",
    "go-http-client",
    "java/",
    "libwww",
    "facebookexternalhit",
    "facebot",
    "whatsapp",
    "telegrambot",
    "discordbot",
    "slackbot",
    "linkedinbot",
    "twitterbot",
    "embedly",
    "preview",
    "bingpreview",
    "ahrefs",
    "semrush",
    "mj12",
    "dotbot",
    "petalbot",
    "bytespider",
    "gptbot",
    "claudebot",
    "claude-web",
    "anthropic",
    "ccbot",
    "perplexity",
    "amazonbot",
    "applebot",
    "google-inspectiontool",
    "googleother",
    "adsbot",
    "mediapartners",
    "storebot",
    "feedfetcher",
    "feedly",
    "validator",
  ].join("|"),
  "i"
)

/** True when the user agent belongs to a crawler, preview fetcher, monitor or HTTP library. */
export function isBotUserAgent(userAgent: string | null | undefined): boolean {
  const ua = (userAgent ?? "").trim()
  if (ua.length < 12) {
    return true
  }
  return BOT_PATTERN.test(ua)
}
