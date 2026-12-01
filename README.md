# Fieldtrip

Fieldtrip is a local-first family trip planner for arranging a day, understanding how stops connect, and making safe changes while traveling. The public repository contains application source, documented public data, a historical migration regression fixture from the already-public SF baseline, and synthetic test fixtures. It does not contain the future Japan itinerary or its source files, booking details, confirmation codes, private regional map pack, or populated-trip screenshots. A fresh install starts with an empty trip.

## Run the app

```sh
cd apps/fieldtrip
npm ci
npm run dev
```

For production checks:

```sh
npm run lint
npm run typecheck
npm run test:unit
npm run build
npm run test:e2e
```

Playwright runs five browser projects: Chromium, Firefox, desktop WebKit, tablet WebKit, and mobile WebKit. Install the browsers with `npx playwright install` if they are not already available.

## Product shape

Fieldtrip combines a day timeline, map, selected-stop inspector, and one-handed Today actions. It supports trip import/export, local bookings and costs, evidence records, scenario branches, undo, route references, weather requests, and user-supplied offline map packs. It keeps uncertain hours, access details, transport facts, and geometry explicitly unknown until evidence is entered.

The product is a working candidate, not a family-ready travel authority. Transit schedules, live service, venue hours, venue entrances, family access, and route geometry need current, field-level sources. The included Hokkaido rail data is licensed network context, not a timetable or a route plan. Review [`PUBLICATION_SCOPE.md`](PUBLICATION_SCOPE.md) and the feature inventory before relying on any capability.

## Privacy and external services

Trip data is stored in this browser's IndexedDB and is not encrypted at rest. Imports and user-supplied map packs are processed locally. Encrypted portable backup and optional manual family sync are available; family sync uses a WebDAV file chosen by the family and requires testing with that provider and the actual devices. No Fieldtrip account, analytics, booking provider, routing API, or paid map key is required.

The default basemap makes no external map-tile requests. Online OpenStreetMap tiles, a user-configured Valhalla endpoint, and weather forecasts are opt-in. The app states when those providers receive a request. Do not commit backups, exported trips, `.env` files, private map packs, personal screenshots, or booking details.

## Design and data notices

The UI uses the shadcn/ui Nova preset, Tailwind, Lucide, and a monochrome light/dark/system theme. See [`apps/fieldtrip/DESIGN_SYSTEM.md`](apps/fieldtrip/DESIGN_SYSTEM.md) for interaction and visual rules. Public-data attribution is in [`apps/fieldtrip/MLIT_N02_25_ATTRIBUTION.md`](apps/fieldtrip/MLIT_N02_25_ATTRIBUTION.md) and [`apps/fieldtrip/THIRD_PARTY_NOTICES.md`](apps/fieldtrip/THIRD_PARTY_NOTICES.md).
