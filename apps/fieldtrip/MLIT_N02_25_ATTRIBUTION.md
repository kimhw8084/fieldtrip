# MLIT N02-25 rail and N03-2026 Hokkaido region

The Hokkaido rail-reference asset at `public/data/mlit-hokkaido-rail.json` uses two official MLIT datasets:

- [National Land Numerical Information Railway Data N02-25](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html), dated through 2025-12-31.
- [National Land Numerical Information Administrative Areas N03-2026](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html), dated 2026-01-01; its Hokkaido municipal polygons select the regional subset.

**Attribution:** National Land Numerical Information (Railway data, N02-25) and Administrative Areas (N03-2026), Ministry of Land, Infrastructure, Transport and Tourism, Japan. Hokkaido area filtered and processed by Fieldtrip.

**License:** CC BY 4.0 under the [National Land Numerical Information terms](https://nlftp.mlit.go.jp/ksj/other/agreement.html).

**Source archives:** N02-25 SHA-256 `aaf76af133b2e771e538fabc4646d2e443dc1d5a67b221382a28d744e706cc9f`; N03-2026 Hokkaido SHA-256 `075eaa5ddd53689a4d2efb647fb85a8aed44d9a364d574402cb9208470254dc9`. Both were accessed 2026-12-01.

**Processing:** `scripts/build-mlit-hokkaido-rail.mjs` verifies both archive hashes, uses point-in-polygon membership in the official Hokkaido municipal polygons, and retains 1,090 rail-section and 454 station features from N02-25. The boundary polygons are only a filter; the runtime asset contains N02 rail geometry and station features, not N03 boundaries. Fieldtrip uses it for local, user-reviewed infrastructure corridor references. It contains no family itinerary, user location, timetable, fare, platform, accessibility, or live-service data.
