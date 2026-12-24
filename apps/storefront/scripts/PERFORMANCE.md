# Catalog performance checks

The storefront build checks the gzipped first-load JavaScript of home, store,
category, product and search against **150,000 bytes per route** (home, store, category and product have accepted limits for now, owner decision OL7). It counts the
union of each page's chunks and all ancestor layouts, including the framework
and webpack runtime. Async overlay chunks are excluded until requested. Next's
printed route table alone can omit shared layout bytes.

Run `npm run build` in the storefront. To inspect a previously built directory,
run `node scripts/route-js-budget.mjs <dist-directory>`. The checker fails closed
if a required route or chunk is missing. Its unit tests run with
`node --test scripts/__tests__/route-js-budget.test.mjs`.

## Slow 4G reproduction

Use a production build, the catalog-only local backend and a dedicated Chrome
profile. Do not measure a development build. On a lane host use only the assigned
loopback ports and the wrappers:

```sh
# First terminal: the catalog-only lane backend.
HOST=127.0.0.1 lane-dev backend

# In the storefront, build first, then enter a shell holding the shared lock.
lane-heavy npm run build
lane-heavy bash
lane-dev storefront start > "$LANE_OUT/measure-storefront.log" 2>&1 &
storefront_pid=$!
lane-chrome "$LANE_CHROME_PORT" "$LANE_OUT/chrome" > "$LANE_OUT/measure-chrome.log" 2>&1 &
chrome_pid=$!
trap 'kill "$chrome_pid" "$storefront_pid" 2>/dev/null || true' EXIT
until curl -fsS "http://127.0.0.1:$LANE_STOREFRONT_PORT/us" -o /dev/null && curl -fsS "http://127.0.0.1:$LANE_CHROME_PORT/json/version" -o /dev/null; do sleep 1; done
node scripts/measure-lcp.mjs "http://127.0.0.1:$LANE_STOREFRONT_PORT" "http://127.0.0.1:$LANE_CHROME_PORT" > "$LANE_OUT/lcp.json"
exit
# Stop the backend with Ctrl-C in its original terminal.
```

The locked shell keeps Chrome and storefront on the same two-core affinity as
the comparison runs. Run heavy builds/tests and browser audits through
`lane-heavy` on a lane host. Stop the processes you
started after measuring. Other hosts should supply their own private storefront
and Chrome URLs. The measurement script never starts services or touches a DB.
Optional final arguments select the product and category handles.

The fixed **applied** CDP profile is 150 ms latency, 1.6 Mbps downstream,
750 Kbps upstream, 4x CPU slowdown, 375 x 812 CSS pixels and DPR 1. Each route gets
three cold browser contexts with the service worker blocked and browser cache
disabled. The age cookie represents an already confirmed adult. No account, bag,
tracking or checkout data is created. Record medians, individual runs and CLS.
The browser remains connected after the script exits so its owner can stop it.

The script waits six seconds after load to include late LCP candidates and layout
shifts. `scriptBytes` includes any idle prefetch that occurs during that window;
use the build checker for initial JS, rather than treating prefetched JS as free.
Fonts are measured as transferred response bodies. LCP and CLS come from browser
PerformanceObserver entries. The observer's CLS total is conservative across the
whole capture, rather than the maximum session window.

Keep server image-optimizer/cache state consistent when comparing builds. Report
cold optimizer outliers and host load variation, and keep applied CDP results
separate from Lighthouse's **simulated** throttling. The older 3.8 s simulated
result is not an applied-profile baseline. These lab checks do not establish
real-device INP or US-to-origin TTFB; catalog HTML edge caching is separate work.

The existing Lighthouse CI configuration remains available with `npm run lhci`.
Its default server command uses the normal local development port, so a lane host
must use its own wrapper and an explicit private-port configuration instead.

For cold overlay regression checks against the same services, run:

```sh
node scripts/check-overlay-loading.mjs "http://127.0.0.1:$LANE_STOREFRONT_PORT" "http://127.0.0.1:$LANE_CHROME_PORT" "$LANE_OUT/shots/overlays"
```

This blocks idle prefetch in its disposable contexts, verifies first-intent chunk
loading, Escape/Forward/Back, query entry, and axe in open bag, search and product
overlays at both widths and themes. It never adds an item or creates a cart.

## Recorded optimization steps

All LCP values below are median milliseconds from the same applied profile above,
with catalog-only placeholder media. Shared-host variation is visible; the byte
reduction does not demonstrate an LCP improvement.

| Route | Baseline | Static fonts | Deferred overlays | Catalog trim | Image priority |
| --- | ---: | ---: | ---: | ---: | ---: |
| home | 1884 | 2000 | 1908 | 1932 | 1948 |
| store | 1552 | 1456 | 1556 | 1644 | 1564 |
| category | 1492 | 1608 | 1964 | 1624 | 1884 |
| product | 1308 | 1336 | 1332 | 1628 | 1944 |
| search | 1272 | 1540 | 1524 | 1744 | 1728 |

Initial JS in decimal gzip KB, counting inherited layouts:

| Route | Baseline | Static fonts | Deferred overlays | Catalog trim | Image priority |
| --- | ---: | ---: | ---: | ---: | ---: |
| home | 193.17 | 193.13 | 157.38 | 145.13 | 145.04 |
| store | 224.44 | 224.41 | 198.24 | 149.79 | 149.79 |
| category | 224.00 | 223.97 | 197.80 | 149.35 | 149.35 |
| product | 194.56 | 194.52 | 163.23 | 149.29 | 149.26 |
| search | 196.29 | 196.26 | 151.02 | 140.35 | 140.25 |

The final build hook enforces these byte budgets. Font response bodies on the home
route fell from 121,436 to 89,716 bytes. Real-media LCP and real-device INP remain
unverified; the 1.2 second LCP goal is still unmet.

The final recheck after adding the loading skeleton's status role and waiting for
the deferred bag host's own commit used the same profile and produced the following results. No finite animation is still running
when the overlay audit takes an axe snapshot. Its cold toast fixture waits for the
committed provider, and history/listbox checks wait for the preceding state change.

| Route | Final JS, gzip KB | Final LCP, ms | Font response bodies, KB |
| --- | ---: | ---: | ---: |
| home | 145.04 | 1608 | 89.72 |
| store | 149.79 | 1336 | 89.72 |
| category | 149.35 | 1464 | 89.72 |
| product | 149.26 | 1352 | 104.33 |
| search | 140.25 | 1520 | 119.03 |

Final-run maximum CLS was 0.00015. All five applied-profile LCP medians still exceed
1.2 seconds; do not describe the byte-budget pass as an LCP-budget pass.

Direct bag URLs mount through the host's committed flag. Reading the provider's
newer open snapshot while this boundary was still hydrating caused an HTML
mismatch; the cold overlay audit asserts that all four states have no browser
exceptions, including direct bag URLs.

A separate instrumented home trace on the same placeholder media recorded TTFB
534.5 ms, 96,167 bytes of compressed HTML, image load at 1014.6 ms and LCP at
1684 ms, with 754 ms in long tasks before LCP. The load-to-render gap points to
startup/render work beyond the route's script transfer size. This diagnostic
sample is separate from the three-run medians and does not establish INP.
