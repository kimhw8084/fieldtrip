# Fieldtrip

Fieldtrip is a local-first family travel planner built with React, TypeScript, and Vite. It is an evolving product candidate, not a replacement for an existing production travel workflow.

## Run locally

```sh
nvm use
npm ci
npm run dev
```

A new install starts with an empty local “New trip” draft dated in the device timezone. It contains no migrated itinerary or personal travel data. Import a supported trip ZIP as its own trip. Attach later execution research from **More → Current trip → Add source file** to keep it searchable without changing itinerary, booking, cost, schedule, or route facts. Trip data stays in that browser until you export a validated backup. You can also export a passphrase-protected encrypted backup for manual transfer. The browser's IndexedDB copy remains unencrypted; imported booking details and confirmation codes must not be placed in public source or a public demo. Historical trips are retained only as lossless migration and regression sources.

Trip ZIP imports are limited to 100 MB compressed. Source-reference ZIP attachments are limited to 300 MB compressed, but Fieldtrip extracts only explicitly supported files and keeps the expanded-data limit at 20 MB (100 files, 5 MB per file). Nested ZIPs, scripts, PDFs, and rendered HTML are ignored. Reference material is searchable and may have focused previews; attaching it never applies reservations, place pins, schedules, or route geometry. The source ZIP itself is not retained.

```sh
npm run build       # TypeScript project build and Vite production bundle
npm run lint
npm run typecheck
npm run test:unit
npm run test:e2e
npm run preview     # serve the last production build locally
```

`package-lock.json` pins the dependency tree. The supported Node versions are recorded in `package.json`; `.nvmrc` selects the verified runtime. The official shadcn CLI initialized this app with the Nova preset, Radix base, neutral palette, and Lucide icons. Configuration is in `components.json`.

On iPhone, Fieldtrip opts into the safe-area viewport and reserves the top inset for the app header. Safari's Add to Home Screen uses a dedicated 180px touch icon; the web manifest supplies 192px, 512px, and safe-area maskable PNG icons for standalone installs. The browser's theme-color follows the selected light/dark theme. Install metadata and declared icon dimensions are checked in the production-browser suite.

The enduring density, hierarchy, touch, focus, motion and screenshot rules are documented in [`DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) and enforced where practical by Playwright visual and interaction checks.

## Data and privacy

- Trips, scenarios, bookings, costs, field notes, and the optional map pack live in local IndexedDB.
- JSON import validates the full app-store schema. Trip ZIPs are bounded to 100 MB compressed and 20 MB expanded; source-reference ZIPs are bounded to 300 MB compressed but only explicitly allowlisted files are extracted, with the same expanded limits. A rejected file does not replace the current store.
- Encrypted portable backups and family sync use Web Crypto PBKDF2-HMAC-SHA-256 (600,000 iterations) with AES-256-GCM; the passphrase never leaves the device. Backup import decrypts and validates the store before replacing local data. A lost passphrase cannot be recovered.
- Optional family sync uses a family-owned HTTPS WebDAV file: open **More → Encrypted family sync**, enter the same file URL and shared passphrase on each device, and sync manually. A WebDAV username/password is optional and memory-only. Fieldtrip uploads ciphertext and requires CORS GET/PUT, a visible strong ETag, and conditional writes. Edits to separate trips can merge; conflicting edits to the same trip stop for review without overwriting either side. This does not provide real-time collaboration or recover a lost passphrase. Test the server and family devices before relying on it.
- A trip export contains trip data and its preserved source payload. It intentionally does not include the regional map pack.
- No Fieldtrip account, analytics, booking provider, routing API, or paid API is required. Family sync is optional, manual, and uses storage the family chooses. It is not real-time shared editing; IndexedDB remains unencrypted at rest, and there is no key recovery.
- Historical reference sources are retained byte-for-byte where migration requires it; their photos and map packs are not bundled into this candidate.
- No private future trip itinerary, booking record, confirmation code, or credential is committed here. User-supplied trip packages and regional map packs are tested from local paths; they are never used for committed screenshots or public builds, and only aggregate validation results are reported. Browser screenshots use a clearly synthetic fixture.

## Maps and offline use

The default map is local-only, with no external basemap requests. A user can explicitly load OpenFreeMap's MapLibre vector style; it requires no API key and its public instance currently permits free use, but has no SLA guarantee. The viewport area is sent to the map provider; trip records remain on the device. Regional offline maps are separate PMTiles packs. Fieldtrip does not download or package tiles from `tile.openstreetmap.org`, whose policy prohibits offline/prefetch use. See [OpenFreeMap terms and privacy](https://openfreemap.org/privacy/) and the [OpenStreetMap tile usage policy](https://operations.osmfoundation.org/policies/tiles/).

Selecting an activity with a sourced coordinate centers the map, and a focus button remains available after the mobile inspector closes. The action is labeled as a point and warns when that point is only representative; it never implies a confirmed venue entrance. Zoom is capped by the installed offline pack. Dedicated venue entrance insets and coordinate correction are still pending.

For regional offline use, open **More → Offline & maps** and install a PMTiles file that you have permission to store offline. The UI verifies the header, readable center tile, file size (up to 300 MiB), and SHA-256; it keeps the pack in IndexedDB on this device, records the supplied attribution and terms URL, and does not upload it. The browser quota check may still reject a large pack when the current device cannot safely retain it. A vector pack needs Protomaps `earth`, `water`, and `roads` layers; raster packs use their own rendered tiles. The included Noto Sans glyph PBFs are hash-matched against the legacy public asset-rights manifest and ship under the SIL Open Font License (see `public/glyphs/OFL.txt`).

The PWA shell caches same-origin app files after first online load. In a cold offline session, the trip data and an already installed PMTiles pack can remain available. This does not make online raster tile sources available offline.

## Current scope limits

This is a functional migration candidate, not yet a complete travel operating system. It preserves supported historical sources losslessly and imports validated trip packages locally. Names do not create pins, and routes without supported geometry remain unknown until sourced. An optional user-configured Valhalla endpoint can return reference geometry, not schedule or live-service facts; optional forecasts are user-requested and date-limited. Place photos can be attached locally after a rights declaration and are included in backups. Dedicated venue insets, editable legacy cost-cockpit conversion, family-provider and physical-device qualification, live transit, and complete airport/opening-hours validation remain incomplete.

See [`DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) for interaction standards and [`FEATURE_INVENTORY.md`](./FEATURE_INVENTORY.md) for the source and test mapping.
