# Fieldtrip app

This folder contains the React, TypeScript, and Vite application. See the repository [README](../../README.md) for setup, privacy, and current product limits.

## Local development

```sh
npm ci
npm run dev
```

The app opens to a blank local trip. Trip content is stored in IndexedDB on this browser. It is not loaded from the public repository or a shared account.

## Checks

```sh
npm run lint
npm run typecheck
npm run test:unit
npm run build
npm run test:e2e
```

The package lockfile pins dependencies. `components.json` records the official shadcn/ui Nova preset configuration. `DESIGN_SYSTEM.md` describes reusable visual and interaction standards. `FEATURE_INVENTORY.md` links key workflows to source and acceptance tests.
