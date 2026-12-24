# Offline analytics geography

These files contain public geography only. Runtime code makes no external map, geocoding or tile requests.
No customer address is sent to a provider. Unknown ZIPs stay unmapped, never guessed.

- `zip-centroids.json`: 2020 US Census ZCTA Gazetteer, national coverage (50 states, DC, Puerto Rico).
  Key is the five-character GEOID. Values are `[latitude, longitude]` from `INTPTLAT`/`INTPTLONG`, rounded
  to two decimal places. These are representative area points, not delivery addresses or exact centroids.
  ZIP+4 uses its first five digits. ZCTAs do not cover every USPS ZIP (including some PO boxes and newer codes).
- `states.json`: 2024 Census state boundaries, 1:20,000,000 KML. Outer polygon rings, longitude/latitude
  rounded to three decimals. Holes omitted for a background outline, not suitable for boundary adjudication.
- `counties.json`: the equivalent 2024 county boundaries. Only used as context at closer zoom levels.

## Source and licence

US Census Bureau, public domain US government geography. No attribution restriction or paid key.
Census public-access policy: https://www2.census.gov/foia/ds_policies/ds027.pdf
Catalog licence for the boundary products: https://creativecommons.org/publicdomain/zero/1.0/

Source pages:
- https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.2020.html
- https://www.census.gov/geographies/mapping-files/2024/geo/carto-boundary-file.html
- https://www.census.gov/programs-surveys/geography/guidance/geo-areas/zctas.html

Downloaded 2026-12-04. Original ZIP archive URLs and SHA-256:

| File | Source | SHA-256 |
| --- | --- | --- |
| ZCTA | https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2020_Gazetteer/2020_Gaz_zcta_national.zip | `335402fb16b41303a3760f8956d2af005bbd6919b8dc6f4a96048af0005957a6` |
| States | https://www2.census.gov/geo/tiger/GENZ2024/kml/cb_2024_us_state_20m.zip | `37337db59415f010c594fba96a48aa6e950e633dc0e555cc7b1ce8edd794c673` |
| Counties | https://www2.census.gov/geo/tiger/GENZ2024/kml/cb_2024_us_county_20m.zip | `590c1bfc1ae2746163a7417100670680a4a0ca79a577771e3c7c6821eea5149f` |

The map uses a fixed global 0.1-degree grid (about 11 km north/south). Zoom never refines it.
The server suppresses cells with fewer than three distinct browsers or three placed orders before returning JSON
or CSV. Order cells are calculated from the public ZIP representative point. Neither source points nor ZIP codes
are returned. Source shares include released visitor cells only, with complementary suppression when either
source has one or two visitors. This is small-cell suppression, not a guarantee against comparisons across dates
or overlapping cohorts. Access is limited to explicitly assigned owner/manager user accounts.
