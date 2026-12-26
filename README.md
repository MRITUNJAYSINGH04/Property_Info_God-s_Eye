# Property Info God's Eye (`Property_Info_God-s_Eye`)

**All-India On-Demand Geospatial & Real-Estate Intelligence Platform** built on top of MapLibre GL, Supercluster, and an async FastAPI Stale-While-Revalidate (SWR) multi-source aggregation engine.

Pan or zoom into **any city, locality, or 6-digit PIN code across India** (or switch between 13 pre-indexed metros including Gurugram, Pune, Mumbai, Bengaluru, Hyderabad, Chennai, Kolkata, Ahmedabad, New Delhi, Jaipur, Chandigarh, Kochi, and Lucknow) to stream live building footprints, State RERA compliance metadata, Ready Reckoner vs. market pricing, parking & flat-buyer specs, airport/railway/metro distance matrices, Wikimedia/satellite photos, and live AQI/elevation telemetry.

---

## Key Capabilities

- **All-India Viewport-Driven Tile Loading (`z/x/y`):** Dynamically loads only the active map viewport using slippy-map tile keys (`z=12`/`13`), with client-side `Supercluster` clustering at `z < 12` and individual interactive pins at `z >= 12`.
- **Stale-While-Revalidate (SWR) & Parallel Mirror Racing:** Two-phase SSE stream (`/api/viewport/stream`) emits cached/instant locality data in `<50ms`, while racing 4 OpenStreetMap Overpass mirrors in parallel (`asyncio.wait(..., return_when=FIRST_COMPLETED)`, `6s` timeout) and persisting tiles to SQLite (`cache/tile_cache.db`, WAL mode) for `<5ms` revisits.
- **Multi-State RERA Adapters:** Covers `MahaRERA`, `HRERA`, `K-RERA`, `TGRERA`, `TNRERA`, `GujRERA`, `UP-RERA`, `WBRERA`, `RERA Rajasthan`, `K-RERA Kerala`, `MP-RERA`, `RERA Chandigarh`, and `Delhi RERA`.
- **A-to-Z Property Dossier Drawer:**
  - **Photo Gallery & Lightbox:** Wikimedia Commons Geosearch + Wikipedia Geosearch + Esri World Imagery satellite pinpoint preview.
  - **Plain-Text Full Street Address & Civic Hierarchy:** OSM `addr:*` + Photon reverse geocoding + India Post PIN lookup with one-click **Copy Address**.
  - **Seller, Owner, Buyer & Contact Directory:** Developer/promoter details, public OSM/RERA contacts (`Verified Public Record` vs `Directory Lookup`), active buyer demand profile, negotiation spread, and deep links to official IGR/RERA and live portal listings.
  - **Parking & Flat-Buyer Checklist:** Covered stilt/basement slots, visitor/two-wheeler parking, EV charging readiness, BHK configurations, carpet vs. super built-up area, water/power backup, security/lifts, maintenance, and estimated property tax.
  - **Airport, Railway & Civic Distance Matrix:** Nearest commercial airport (`INDIA_AIRPORTS`), major railway junction (`INDIA_RAILWAY_JUNCTIONS`), metro/rail station, hospital, school, park, and competing properties.
- **Interactive Click-to-Fly-To Map Navigation:** Clicking any distance item or live HUD chip flies the map camera (`flyTo`) to that pinpoint, renders a dashed route line + pulsing target marker + popup, and provides a **`Return to Property`** pill.

---

## System Architecture

```mermaid
flowchart TB
    subgraph Frontend["Frontend — Vite + MapLibre GL + Supercluster (127.0.0.1:5173)"]
        UI["Map Explorer + Telemetry HUD"]
        SC["Supercluster Spatial Index"]
        Drawer["A-to-Z Property Dossier Drawer"]
        UI --> SC
        UI --> Drawer
    end

    subgraph Backend["Async FastAPI Backend (127.0.0.1:8765)"]
        API["REST & SSE Endpoints (/api/viewport/stream, /api/entity-details, /api/geocode)"]
        SWR["SWR Engine & Per-Tile asyncio.Lock"]
        Race["4-Mirror Overpass Parallel Race (6s timeout)"]
        RERA["All-India State RERA & Benchmark Adapters"]
        API --> SWR
        SWR --> Race
        SWR --> RERA
    end

    subgraph Storage["Local Storage & Static Datasets"]
        SQLite["SQLite Tile & Entity Cache (cache/tile_cache.db, WAL)"]
        Static["Static Metro Datasets (web/public/data/ & web/src/data/)"]
    end

    subgraph Upstream["Upstream Free / Public Internet Sources"]
        OSM["OSM Overpass Mirrors (de, kumi, mail.ru, private.coffee)"]
        Photon["Photon OSM Geocoder & Reverse Geocode"]
        PinAPI["India Post PIN API (api.postalpincode.in)"]
        Meteo["Open-Meteo Elevation & Air Quality (AQI)"]
        Wiki["Wikimedia Commons & Wikipedia Geosearch"]
        Esri["Esri World Imagery Satellite Preview"]
    end

    Frontend -- "HTTP / SSE (/api proxy)" --> Backend
    SWR <--> SQLite
    Frontend --> Static
    Race --> OSM
    API --> Photon
    API --> PinAPI
    SWR --> Meteo
    API --> Wiki
    API --> Esri
```

---

## Entity-Relationship Diagram

```mermaid
erDiagram
    CITY_LOCALITY ||--o{ SPATIAL_TILE : contains
    SPATIAL_TILE ||--o{ PROPERTY_ENTITY : caches
    PROPERTY_ENTITY ||--o| RERA_RECORD : matches
    PROPERTY_ENTITY ||--o| SELLER_OWNER_CONTACT : has
    PROPERTY_ENTITY ||--o| UNIT_SPEC_PARKING : describes
    PROPERTY_ENTITY ||--o{ TRANSIT_CIVIC_NODE : nearest_to
    PROPERTY_ENTITY ||--o{ PROPERTY_MEDIA : displays
    PROPERTY_ENTITY ||--o{ DATA_PROVENANCE : attributed_to

    CITY_LOCALITY {
        string city
        string state
        string zone
        string pin
        float price_sqft
        float circle_rate
        float yield_pct
    }
    SPATIAL_TILE {
        string tile_key PK
        float updated_at
        string phase
    }
    PROPERTY_ENTITY {
        string id PK
        string name
        string category
        string subtype
        float lat
        float lng
        int height
    }
    RERA_RECORD {
        string portal
        string reg_id
        string status
        float stamp_duty_pct
        int compliance_score
    }
    SELLER_OWNER_CONTACT {
        string developer
        string role
        string phone
        string email
        string website
        string listing_channel
        string buyer_profile
    }
    UNIT_SPEC_PARKING {
        string configs
        string carpet_range_sqft
        int floors
        string covered_slots
        string ev_charging
    }
    TRANSIT_CIVIC_NODE {
        string id
        string name
        string kind
        float distance_m
        float road_km
        int drive_min
    }
    PROPERTY_MEDIA {
        string url
        string caption
        string source
    }
    DATA_PROVENANCE {
        string name
        string url
        string status
    }
```

---

## Viewport Data-Flow & SWR Sequence

```mermaid
sequenceDiagram
    actor User
    participant Map as MapLibre + Supercluster (5173)
    participant API as FastAPI SWR Engine (8765)
    participant DB as SQLite tile_cache.db
    participant Race as 4 Overpass Mirrors + Open-Meteo

    User->>Map: Pan / Zoom or Search City / 6-digit PIN
    Map->>API: EventSource GET /api/viewport/stream?west&south&east&north&zoom
    API->>DB: Lookup z/x/y tiles
    alt Cache Hit (Fresh < 6h)
        DB-->>API: Cached tile payload
        API-->>Map: SSE Phase 1 ("cached", <10ms)
        Map->>Map: Render Supercluster / Pins + HUD
    else Cache Miss or Stale
        API-->>Map: SSE Phase 1 ("instant", <50ms locality benchmarks)
        par Parallel Upstream Race
            API->>Race: asyncio.wait(4 Overpass mirrors, FIRST_COMPLETED, 6s)
            API->>Race: Open-Meteo Elevation + AQI
        end
        Race-->>API: Fastest mirror elements + live AQI/Elevation
        API->>DB: Persist enriched tile to SQLite (WAL)
        API-->>Map: SSE Phase 2 ("live", updated entities & latencies)
        Map->>Map: Smoothly update pins, counts & HUD telemetry
    end
```

---

## Data Sources & Attribution

| Source | Protocol / Endpoint | Extracted Fields | Cache TTL | Classification |
| :--- | :--- | :--- | :--- | :--- |
| **OSM Overpass (4-Mirror Race)** | `POST /api/interpreter` (`overpass-api.de`, `kumi`, `mail.ru`, `private.coffee`) | Buildings, apartments, commercial towers, schools, hospitals, parks, metro/rail/bus nodes, `contact:*` tags | 6 hours (SQLite) | `Verified Public Record` |
| **State RERA Adapters** | `MahaRERA`, `HRERA`, `K-RERA`, `TGRERA`, `TNRERA`, `GujRERA`, `UP-RERA`, etc. | Portal URL, stamp duty %, state regulatory mapping, project match metadata | 6 hours | `Adapter Ready` / `~ Estimated` |
| **Locality & Portal Benchmarks** | Internal `INDIA_LOCALITIES` + Magicbricks/portal index | Price/sq.ft, Ready Reckoner circle rate, 2BHK rent median, rental yield %, buyer demand profile | Static + Live | `~ Estimated` / `Verified Listing` |
| **Photon OSM Geocoder** | `GET https://photon.komoot.io/api/` & `/reverse` | All-India city/locality search & reverse-geocoded street, district, PIN | On-demand | `Verified Public Record` |
| **India Post PIN API** | `GET https://api.postalpincode.in/pincode/{pin}` | 6-digit Indian PIN code post office, district, state resolution | On-demand | `Verified Public Record` |
| **Open-Meteo Elevation & AQI** | `GET api.open-meteo.com/v1/elevation` & `air-quality-api` | Terrain elevation (m), flood risk tier, European AQI, PM2.5 | 6 hours (SQLite) | `Live` |
| **Wikimedia & Wikipedia Geosearch** | `commons.wikimedia.org/w/api.php` & `en.wikipedia.org/w/api.php` | Geotagged area/landmark photos, thumbnails, captions | 6 hours (SQLite) | `Verified Public Record` |
| **Esri World Imagery** | `server.arcgisonline.com/.../World_Imagery` | High-res satellite pinpoint snapshot fallback | On-demand | `Live Imagery` |

---

## Backend API Endpoints (`127.0.0.1:8765`)

| Method & Route | Description |
| :--- | :--- |
| `GET /api/health` | Service health check, version, indexed cities & localities count |
| `GET /api/cities` | Returns all 13 Indian metro presets and locality benchmarks |
| `GET /api/viewport` | Fast SWR JSON viewport query (`west`, `south`, `east`, `north`, `zoom`, `force`) |
| `GET /api/viewport/stream` | Two-phase Server-Sent Events (`text/event-stream`) viewport loader |
| `GET /api/entity-details` | Full property dossier: photos, reverse address, airport/rail matrix, parking, checklist, seller/buyer intel |
| `GET /api/geocode?q=` | All-India city, locality, and 6-digit PIN code geocoder |
| `GET /api/reverse?lat=&lng=` | Reverse-geocode street address, locality, city, state, and PIN code |
| `GET /api/export` | Export visible viewport entities as `CSV` or `JSON` |
| `POST /api/prewarm` | Pre-warm spatial tile cache for top 12 Indian cities |

---

## Project Structure

```text
Property_Info_God-s_Eye/
├── backend.py                     # FastAPI server (port 8765) & startup pre-warmer
├── requirements.txt               # Python dependencies (fastapi, uvicorn, httpx, pydantic)
├── pipeline/
│   ├── all_india_engine.py        # SWR engine, 4-mirror Overpass race, SQLite tile cache, RERA & media enrichment
│   └── ...                        # Legacy Flat Finder crawlers & OCR scripts
├── scripts/
│   └── fetch_pune_mumbai_data.py  # Offline Overpass data ingestion script
├── data/
│   ├── cities.json                # Metro bounding boxes & centers
│   └── verified/                  # Verified Gurugram brochure & RERA unit datasets
└── web/
    ├── index.html                 # App shell
    ├── vite.config.js             # Vite dev server & /api proxy to 127.0.0.1:8765
    ├── package.json               # Frontend dependencies (maplibre-gl, supercluster, vite)
    ├── public/data/               # Static city JSON/GeoJSON/CSV datasets
    └── src/
        ├── main.js                # Map initialization, city switcher, Gurugram filters
        ├── all_india.js           # Supercluster, SWR SSE client, Telemetry HUD, A-to-Z Drawer & Fly-To
        ├── map.js                 # MapLibre base styles, 3D buildings & highlight layers
        └── style.css              # Dark/light themes, HUD, drawer & lightbox styles
```

---

## Quick Start (Local Setup)

### Prerequisites
- **Python 3.10+**
- **Node.js 18+** & `npm`

### 1. Install Backend Dependencies & Start FastAPI (`127.0.0.1:8765`)
```bash
pip install -r requirements.txt
python backend.py
```

### 2. Install Frontend Dependencies & Start Vite (`127.0.0.1:5173`)
```bash
cd web
npm install
npm run dev -- --host 127.0.0.1 --port 5173
```

Open **`http://127.0.0.1:5173/?city=pune&nointro=1`** (or `http://127.0.0.1:5173`) in your browser.

### Optional: Refresh Static Pune & Mumbai Datasets
```bash
python scripts/fetch_pune_mumbai_data.py
```

---

## Deploy to Vercel (Zero-Config)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/MRITUNJAYSINGH04/Property_Info_God-s_Eye)

This repository includes [vercel.json](vercel.json) and the Python ASGI serverless entry point [api/index.py](api/index.py):

- **Frontend Build:** `cd web && npm install && npm run build` (outputs `web/dist`).
- **Serverless API:** All `/api/*` routes map to `api/index.py` (FastAPI), automatically switching SQLite tile caching to `/tmp/property_cache/` when `VERCEL=1` is set.
- **Browser Fallback:** If a serverless invocation hits Vercel's Hobby 10s timeout, [fallbackClient.js](web/src/lib/fallbackClient.js) seamlessly falls back to browser-side `IndexedDB` caching + direct CORS queries to Overpass, Photon, Open-Meteo, and Wikimedia Commons.
- **Optional Environment Variable:** Set `VITE_API_BASE_URL` only if you host the FastAPI backend on a separate domain; leave unset for same-origin Vercel deployment.
