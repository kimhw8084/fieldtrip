# Third-party notices

## Noto Sans glyph data

The local vector-map label files under `public/glyphs/Noto Sans Regular/` come from [protomaps/basemaps-assets](https://github.com/protomaps/basemaps-assets/tree/main/fonts), whose README identifies the font glyph assets as SIL Open Font License files. The inherited public asset-rights manifest records the copied file identities and hashes. License text: [`public/glyphs/OFL.txt`](./public/glyphs/OFL.txt).

The distributed file hashes are:

- `0-255.pbf`: `62c6d49b15fa836eb6aa45e259c7ca6762f44b011b09e47776efbe4a6db1b397`
- `256-511.pbf`: `2eca7561f9f566bcacfda5dd04fb5880baec1328ec0f5484678289a13994de8a`

## MapLibre GL JS

MapLibre GL JS is distributed under BSD-3-Clause. The dependency license text is included in [`THIRD_PARTY_NOTICES_MapLibre.txt`](./THIRD_PARTY_NOTICES_MapLibre.txt). Project: [maplibre-gl-js](https://github.com/maplibre/maplibre-gl-js).

## PMTiles

The `pmtiles` npm package declares BSD-3-Clause. Project and license: [protomaps/PMTiles](https://github.com/protomaps/PMTiles). The local SF PMTiles file from the reference repository is not bundled into this candidate.

## OpenStreetMap tiles and data

The interactive online raster basemap uses `tile.openstreetmap.org` and displays `© OpenStreetMap contributors`. OpenStreetMap data is under ODbL; the standard tile server is not an offline-pack source. Follow the [current tile usage policy](https://operations.osmfoundation.org/policies/tiles/). Offline packs must come from a provider/source whose terms explicitly permit local storage and offline use.

## UI icons

Lucide React is distributed under ISC; see [lucide-react](https://github.com/lucide-icons/lucide) and its package license. App dependencies are pinned in `package-lock.json`.
