# National Land Numerical Information N02-25

The regional railway reference asset at `public/data/mlit-sapporo-rail.json` is derived from the Japan Ministry of Land, Infrastructure, Transport and Tourism's [National Land Numerical Information Railway Data N02-25](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html).

**Attribution:** National Land Numerical Information (Railway data, N02-25), Ministry of Land, Infrastructure, Transport and Tourism, Japan. Filtered and processed by Fieldtrip.

**License:** CC BY 4.0 under the [National Land Numerical Information terms](https://nlftp.mlit.go.jp/ksj/other/agreement.html).

**Source archive:** `N02-25_GML.zip`, SHA-256 `aaf76af133b2e771e538fabc4646d2e443dc1d5a67b221382a28d744e706cc9f`. Data through 2025-12-31; accessed 2026-11-29.

**Processing:** `scripts/build-mlit-sapporo-rail.mjs` retains railway section and station features intersecting the Sapporo-area rectangle `[140.7, 42.5, 141.9, 43.4]`. The output contains 400 section and 176 station features. The app uses it only for a user-reviewed, locally matched infrastructure corridor reference. It contains no family itinerary, user location, timetable, fare, accessibility, or live-service data.
