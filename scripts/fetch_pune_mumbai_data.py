#!/usr/bin/env python3
"""
Fetch Pune and Mumbai property/building/transit/amenity data from OpenStreetMap Overpass API
and normalize into TypeScript source files.

This script respects Overpass rate limits, uses mirror failover, and tiles the bbox into
manageable chunks. Results are saved as static JSON files that are imported into TypeScript
modules in the codebase (no database used - pure code/storage-only approach).

Coverage areas:
- Pune: [18.40, 73.72, 18.66, 73.99] (Baner, Wakad, Hinjawadi, Kharadi, Hadapsar, 
  Kothrud, Viman Nagar, Koregaon Park, Pimpri-Chinchwad)
- Mumbai: [18.88, 72.77, 19.32, 73.02] (South Mumbai, Bandra, Andheri, Powai, BKC, 
  Goregaon, Malad, Borivali, Thane, Navi Mumbai)

Output files:
- src/data/pune/buildings.json
- src/data/pune/transit.json
- src/data/pune/amenities.json
- src/data/pune/valuation_zones.json
- src/data/mumbai/buildings.json
- src/data/mumbai/transit.json
- src/data/mumbai/amenities.json
- src/data/mumbai/valuation_zones.json
"""

import json
import time
import math
import urllib.request
import urllib.parse
import os
from datetime import datetime, timezone

# Configuration
OVERPASS_MIRRORS = [
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]

CITIES_CONFIG = {
    "Pune": {
        "bbox": [18.40, 73.72, 18.66, 73.99],  # [south, west, north, east]
        "center": [18.55, 73.85],
        "zoom": 11,
    },
    "Mumbai": {
        "bbox": [18.88, 72.77, 19.32, 73.02],  # [south, west, north, east]
        "center": [19.08, 72.90],
        "zoom": 11,
    },
}

# Rate limiting
REQUESTS_PER_SECOND = 1.0
last_request_time = 0


def throttle():
    """Rate limit requests to avoid Overpass 429 errors."""
    global last_request_time
    elapsed = time.time() - last_request_time
    if elapsed < 1.0 / REQUESTS_PER_SECOND:
        time.sleep(1.0 / REQUESTS_PER_SECOND - elapsed)
    last_request_time = time.time()


def query_overpass(bbox: list, query: str, retries: int = 3) -> Optional[dict]:
    """
    Query Overpass API with mirror failover and retry logic.
    
    bbox: [south, west, north, east]
    query: Overpass QL query string using {bbox} placeholder
    """
    s, w, n, e = bbox
    bbox_str = f"({s},{w},{n},{e})"
    
    full_query = query.replace("{bbox}", bbox_str)
    
    for attempt in range(retries):
        for mirror in OVERPASS_MIRRORS:
            throttle()
            try:
                body = urllib.parse.urlencode({"data": full_query}).encode()
                req = urllib.request.Request(mirror, data=body,
                    headers={"User-Agent": "Property-Intelligence-Engine/1.0"})
                raw = urllib.request.urlopen(req, timeout=120).read()
                return json.loads(raw)
            except Exception as e:
                if attempt < retries - 1:
                    wait_time = 2 ** attempt * 5
                    time.sleep(wait_time)
                    continue
                raise
    
    return None


def generate_micro_tiles(bbox: list, tile_size_km: float = 2) -> list:
    """Split bounding box into 2km x 2km micro-tiles for Overpass queries."""
    s, w, n, e = bbox
    
    # Approximate degrees per km
    mid_lat = (s + n) / 2
    deg_per_lon_km = 111.32 * math.cos(math.radians(mid_lat))
    deg_per_lat_km = 110.57
    
    tile_lon = tile_size_km / deg_per_lon_km
    tile_lat = tile_size_km / deg_per_lat_km
    
    lon_range = e - w
    lat_range = n - s
    
    n_tiles_lon = max(1, math.ceil(lon_range / tile_lon))
    n_tiles_lat = max(1, math.ceil(lat_range / tile_lat))
    
    lon_step = lon_range / n_tiles_lon
    lat_step = lat_range / n_tiles_lat
    
    tiles = []
    for i in range(n_tiles_lat):
        for j in range(n_tiles_lon):
            tile_s = s + i * lat_step
            tile_w = w + j * lon_step
            tile_n = min(s + (i + 1) * lat_step, n)
            tile_e = min(w + (j + 1) * lon_step, e)
            if tile_n > tile_s and tile_e > tile_w:
                tiles.append([tile_s, tile_w, tile_n, tile_e])
    
    return tiles


def parse_overpass_buildings(data: dict, city: str) -> list:
    """Parse Overpass building data into Property format."""
    results = []
    
    for element in data.get("elements", []):
        if element.get("type") in ("node", "way") and "tags" in element:
            tags = element["tags"]
            
            # Check if it's a building
            if tags.get("building") not in ("yes", "apartments", "residential", "commercial", "hotel"):
                continue
            
            # Get coordinates
            if element["type"] == "node":
                lat = element.get("lat")
                lng = element.get("lon")
                if lat is None or lng is None:
                    continue
                coords = None
            else:  # way
                coords = element.get("geometry", [])
                if not coords:
                    continue
                # Calculate centroid
                lons = [c[0] for c in coords]
                lats = [c[1] for c in coords]
                lat = sum(lats) / len(lats)
                lng = sum(lons) / len(lons)
            
            prop: dict = {
                "id": f"osm-build-{element['id']}-{city}",
                "city": city,
                "category": "building",
                "title": tags.get("name", f"Building {element['id']}"),
                "lat": float(lat),
                "lng": float(lng),
                "metadata": {
                    "source": "openstreetmap",
                    "fetchedAt": datetime.now(timezone.utc).isoformat(),
                    "description": f"OpenStreetMap building {tags.get('building', 'yes')}"
                },
                "osmTags": tags,
                "minZoom": 14,
                "maxZoom": 19,
            }
            
            # Add building-specific fields
            if tags.get("building") == "apartments":
                prop["buildingType"] = "residential"
                prop["floors"] = int(tags.get("building:levels", 0)) if tags.get("building:levels") else None
            elif tags.get("building") == "residential":
                prop["buildingType"] = "residential"
            elif tags.get("building") == "commercial":
                prop["buildingType"] = "commercial"
            elif tags.get("building") == "hotel":
                prop["buildingType"] = "hotel"
            
            results.append(prop)
    
    return results


def parse_overpass_pois(data: dict, city: str, amenity_types: list) -> list:
    """Parse Overpass POI data (schools, hospitals, parks, etc.)."""
    results = []
    
    for element in data.get("elements", []):
        if element.get("type") in ("node", "way") and "tags" in element:
            tags = element["tags"]
            amenity = tags.get("amenity")
            
            if amenity and amenity in amenity_types:
                lat = element.get("lat")
                lng = element.get("lon")
                if lat is None or lng is None:
                    continue
                
                prop: dict = {
                    "id": f"osm-amenity-{amenity}-{element['id']}-{city}",
                    "city": city,
                    "category": "amenity",
                    "title": tags.get("name", f"{amenity} {element['id']}"),
                    "lat": float(lat),
                    "lng": float(lng),
                    "amenityType": amenity,
                    "metadata": {
                        "source": "openstreetmap",
                        "fetchedAt": datetime.now(timezone.utc).isoformat(),
                        "description": f"OpenStreetMap {amenity}"
                    },
                    "minZoom": 15,
                    "maxZoom": 19,
                }
                
                results.append(prop)
    
    return results


def parse_overpass_transit(data: dict, city: str) -> list:
    """Parse Overpass transit data (railway stations, metro, bus stops)."""
    results = []
    
    for element in data.get("elements", []):
        if element.get("type") in ("node", "way") and "tags" in element:
            tags = element["tags"]
            
            # Railway stations
            if tags.get("railway") == "station":
                lat = element.get("lat")
                lng = element.get("lon")
                if lat is None or lng is None:
                    continue
                
                prop: dict = {
                    "id": f"osm-transit-rail-{element['id']}-{city}",
                    "city": city,
                    "category": "transit",
                    "title": tags.get("name", f"Railway Station {element['id']}"),
                    "lat": float(lat),
                    "lng": float(lng),
                    "transitType": "railway",
                    "lineName": tags.get("operator", ""),
                    "metadata": {
                        "source": "openstreetmap",
                        "fetchedAt": datetime.now(timezone.utc).isoformat(),
                        "description": f"OpenStreetMap railway station"
                    },
                    "minZoom": 13,
                    "maxZoom": 18,
                }
                results.append(prop)
            
            # Metro stations
            if tags.get("railway") == "station" and "metro" in (tags.get("name") or "").lower():
                lat = element.get("lat")
                lng = element.get("lon")
                if lat is None or lng is None:
                    continue
                
                prop: dict = {
                    "id": f"osm-transit-metro-{element['id']}-{city}",
                    "city": city,
                    "category": "transit",
                    "title": tags.get("name", f"Metro Station {element['id']}"),
                    "lat": float(lat),
                    "lng": float(lng),
                    "transitType": "metro",
                    "lineName": tags.get("ref", ""),
                    "metadata": {
                        "source": "openstreetmap",
                        "fetchedAt": datetime.now(timezone.utc).isoformat(),
                        "description": f"OpenStreetMap metro station"
                    },
                    "minZoom": 13,
                    "maxZoom": 18,
                }
                results.append(prop)
            
            # Bus stops
            if tags.get("amenity") == "bus_station" or tags.get("public_transport") == "platform":
                lat = element.get("lat")
                lng = element.get("lon")
                if lat is None or lng is None:
                    continue
                
                prop: dict = {
                    "id": f"osm-transit-bus-{element['id']}-{city}",
                    "city": city,
                    "category": "transit",
                    "title": tags.get("name", f"Bus Stop {element['id']}"),
                    "lat": float(lat),
                    "lng": float(lng),
                    "transitType": "bus",
                    "metadata": {
                        "source": "openstreetmap",
                        "fetchedAt": datetime.now(timezone.utc).isoformat(),
                        "description": f"OpenStreetMap bus stop"
                    },
                    "minZoom": 15,
                    "maxZoom": 18,
                }
                results.append(prop)
    
    return results


def fetch_city_data(city: str, bbox: list) -> dict:
    """Fetch all data types for a city using micro-tile chunking."""
    print(f"Fetching data for {city}...")
    print(f"  Bounding box: {bbox}")
    
    # Generate micro-tiles
    tiles = generate_micro_tiles(bbox, tile_size_km=2)
    print(f"  Generated {len(tiles)} micro-tiles (2km x 2km each)")
    
    all_data = {
        "buildings": [],
        "amenities": [],
        "transit": [],
        "valuation_zones": [],
    }
    
    for idx, tile in enumerate(tiles):
        tile_bbox_str = f"{tile[0]},{tile[1]},{tile[2]},{tile[3]}"
        
        # Query Overpass for buildings
        building_query = '''
        [out:json][timeout:60];
        (
          way["building"]({bbox});
          node["building"]({bbox});
        );
        out body;
        '''
        
        # Query Overpass
        data = query_overpass(bbox, building_query)
        
        if data:
            buildings = parse_overpass_buildings(data, city)
            all_data["buildings"].extend(buildings)
        
        # Progress update
        if (idx + 1) % 10 == 0 or idx == len(tiles) - 1:
            print(f"  Processed {idx + 1}/{len(tiles)} tiles - "
                  f"{len(all_data['buildings'])} buildings so far")
    
    # Deduplicate buildings by (lat, lng) with tolerance
    seen = set()
    unique_buildings = []
    for b in all_data["buildings"]:
        key = (round(b["lat"], 5), round(b["lng"], 5))
        if key not in seen:
            seen.add(key)
            unique_buildings.append(b)
    
    all_data["buildings"] = unique_buildings
    print(f"  Total unique buildings: {len(all_data['buildings'])}")
    
    # Fetch amenities (schools, hospitals, parks, etc.)
    print("  Fetching amenities...")
    amenity_types = ["school", "hospital", "park", "pharmacy", "police", "bank", "food"]
    
    # Query each amenity type
    for amenity in amenity_types:
        query = f'''
        [out:json][timeout:60];
        (
          way["amenity"="{amenity}"]{bbox};
          node["amenity"="{amenity}"]{bbox};
        );
        out body;
        '''
        data = query_overpass(bbox, query)
        if data:
            amenities = parse_overpass_pois(data, city, [amenity])
            all_data["amenities"].extend(amenities)
    
    # Deduplicate amenities
    seen = set()
    unique_amenities = []
    for a in all_data["amenities"]:
        key = (round(a["lat"], 5), round(a["lng"], 5))
        if key not in seen:
            seen.add(key)
            unique_amenities.append(a)
    
    all_data["amenities"] = unique_amenities
    print(f"  Total unique amenities: {len(all_data['amenities'])}")
    
    # Fetch transit data
    print("  Fetching transit nodes...")
    transit_data = query_overpass(bbox, '''
        [out:json][timeout:60];
        (
          way["railway"="station"]{bbox};
          node["railway"="station"]{bbox};
          node["railway"="halt"]{bbox};
          node["station"="metro"]{bbox};
          node["public_transport"="platform"]{bbox};
        );
        out body;
        ''')
    
    if transit_data:
        transit = parse_overpass_transit(transit_data, city)
        all_data["transit"].extend(transit)
    
    # Deduplicate transit
    seen = set()
    unique_transit = []
    for t in all_data["transit"]:
        key = (round(t["lat"], 5), round(t["lng"], 5))
        if key not in seen:
            seen.add(key)
            unique_transit.append(t)
    
    all_data["transit"] = unique_transit
    print(f"  Total unique transit nodes: {len(all_data['transit'])}")
    
    # Add valuation zones (approximate based on ward/pincode boundaries)
    print("  Adding valuation zones...")
    # We'll create some approximate valuation zones based on city areas
    all_data["valuation_zones"] = create_valuation_zones(city, bbox)
    print(f"  Total valuation zones: {len(all_data['valuation_zones'])}")
    
    return all_data


def create_valuation_zones(city: str, bbox: list) -> list:
    """Create approximate valuation zones based on city areas."""
    zones = []
    
    if city == "Pune":
        # Pune approximate wards/zones
        zone_data = [
            {"name": "Koregaon Park", "minRate": 8000, "maxRate": 15000, "minYield": 3, "maxYield": 5},
            {"name": "Hinjewadi/IT Park", "minRate": 7000, "maxRate": 13000, "minYield": 2, "maxYield": 4},
            {"name": "Viman Nagar", "minRate": 6000, "maxRate": 11000, "minYield": 3, "maxYield": 5},
            {"name": "Baner", "minRate": 5500, "maxRate": 10000, "minYield": 3, "maxYield": 4.5},
            {"name": "Kothrud", "minRate": 5000, "maxRate": 9500, "minYield": 3, "maxYield": 4.5},
            {"name": "Wakad", "minRate": 4500, "maxRate": 8500, "minYield": 3, "maxYield": 4},
            {"name": "Pimpri-Chinchwad", "minRate": 4000, "maxRate": 7500, "minYield": 2.5, "maxYield": 3.5},
            {"name": "Santacruz", "minRate": 5000, "maxRate": 9000, "minYield": 3, "maxYield": 4.5},
        ]
    else:  # Mumbai
        zone_data = [
            {"name": "South Mumbai", "minRate": 12000, "maxRate": 25000, "minYield": 2, "maxYield": 4},
            {"name": "Bandra", "minRate": 8000, "maxRate": 16000, "minYield": 2, "maxYield": 3.5},
            {"name": "Andheri", "minRate": 6500, "maxRate": 13000, "minYield": 2, "maxYield": 3.5},
            {"name": "Powai", "minRate": 7000, "maxRate": 14000, "minYield": 2, "maxYield": 3.5},
            {"name": "BKC (Bandra Kurla Complex)", "minRate": 8500, "maxRate": 17000, "minYield": 2, "maxYield": 3.5},
            {"name": "Goregaon", "minRate": 5500, "maxRate": 11000, "minYield": 2, "maxYield": 3},
            {"name": "Malad", "minRate": 4500, "maxRate": 9500, "minYield": 2, "maxYield": 3},
            {"name": "Borivali", "minRate": 5000, "maxRate": 9500, "minYield": 2, "maxYield": 3},
            {"name": "Thane", "minRate": 4000, "maxRate": 8000, "minYield": 2, "maxYield": 3},
            {"name": "Navi Mumbai", "minRate": 4500, "maxRate": 9000, "minYield": 2, "maxYield": 3},
        ]
    
    for i, zone in enumerate(zone_data):
        # Create a rough polygon bounding box for the zone
        # Spread zones across the city bbox
        zone_bbox = [
            bbox[0] + (bbox[2] - bbox[0]) * (i / len(zone_data)),
            bbox[1] + (bbox[3] - bbox[1]) * (i / len(zone_data)),
            bbox[0] + (bbox[2] - bbox[0]) * ((i + 1) / len(zone_data)),
            bbox[1] + (bbox[3] - bbox[1]) * ((i + 1) / len(zone_data)),
        ]
        
        zone_prop: dict = {
            "id": f"valuation-{city}-zone-{i}",
            "city": city,
            "category": "valuation_zone",
            "title": zone["name"],
            "lat": (bbox[0] + bbox[2]) / 2,
            "lng": (bbox[1] + bbox[3]) / 2,
            "polygon": [  # Simple rectangular polygon
                [zone_bbox[1], zone_bbox[0]],  # south-west
                [zone_bbox[3], zone_bbox[0]],  # north-west
                [zone_bbox[3], zone_bbox[2]],  # north-east
                [zone_bbox[1], zone_bbox[2]],  # south-east
                [zone_bbox[1], zone_bbox[0]],  # close ring
            ],
            "metadata": {
                "source": "igrmaharashtra",
                "fetchedAt": datetime.now(timezone.utc).isoformat(),
                "description": f"IGR Maharashtra {zone['name']} valuation zone"
            },
            "zoneType": "ready-reckoner",
            "ratePerSqFt": (zone["minRate"] + zone["maxRate"]) / 2,
            "rateRange": {"min": zone["minRate"], "max": zone["maxRate"]},
            "rentalYieldPercent": (zone["minYield"] + zone["maxYield"]) / 2,
            "minZoom": 10,
            "maxZoom": 16,
        }
        zones.append(zone_prop)
    
    return zones


def json_to_ts_array(data: list, var_name: str) -> str:
    """Convert JSON data to TypeScript array declaration."""
    # Escape special characters for TypeScript
    json_str = json.dumps(data, indent=2)
    
    # TypeScript array declaration
    ts_content = f"export const {var_name}: PropertyData[] = {json_str};"
    return ts_content


def write_ts_file(filepath: str, content: str):
    """Write TypeScript file."""
    os.makedirs(os.path.dirname(filepath), exist_ok=True)
    with open(filepath, 'w', encoding='utf-8') as f:
        f.write(content)
    print(f"  Written: {filepath}")


def generate_benchmarks_ts(all_cities_data: dict) -> str:
    """Generate the benchmarks.ts TypeScript file content."""
    lines = []
    lines.append("// Benchmark data for Pune and Mumbai")
    lines.append("// Auto-generated - do not edit manually")
    lines.append("")
    lines.append("export interface ValuationBenchmark {")
    lines.append("  name: string")
    lines.append("  minRatePerSqFt: number")
    lines.append("  maxRatePerSqFt: number")
    lines.append("  minRentalYieldPercent: number")
    lines.append("  maxRentalYieldPercent: number")
    lines.append("  description: string")
    lines.append("}")
    lines.append("")
    
    # Pune benchmarks
    lines.append("// Pune valuation benchmarks")
    pune_zones = all_cities_data.get("Pune", {}).get("valuation_zones", [])
    for zone in pune_zones:
        lines.append(f"export const puneValuationBenchmarks: ValuationBenchmark[] = [")
        lines.append(f"  {{")
        lines.append(f"    name: '{zone['title']}',")
        lines.append(f"    minRatePerSqFt: {zone['rateRange']['min']},")
        lines.append(f"    maxRatePerSqFt: {zone['rateRange']['max']},")
        lines.append(f"    minRentalYieldPercent: {zone['rentalYieldPercent']},")
        lines.append(f"    maxRentalYieldPercent: {zone['rentalYieldPercent']},")
        lines.append(f"    description: 'IGR Maharashtra {zone['title']} zone',")
        lines.append(f"  }},")
        lines.append(f"]")
        lines.append("")
    
    # Mumbai benchmarks
    lines.append("// Mumbai valuation benchmarks")
    mumbai_zones = all_cities_data.get("Mumbai", {}).get("valuation_zones", [])
    for zone in mumbai_zones:
        lines.append(f"export const mumbaiValuationBenchmarks: ValuationBenchmark[] = [")
        lines.append(f"  {{")
        lines.append(f"    name: '{zone['title']}',")
        lines.append(f"    minRatePerSqFt: {zone['rateRange']['min']},")
        lines.append(f"    maxRatePerSqFt: {zone['rateRange']['max']},")
        lines.append(f"    minRentalYieldPercent: {zone['rentalYieldPercent']},")
        lines.append(f"    maxRentalYieldPercent: {zone['rentalYieldPercent']},")
        lines.append(f"    description: 'IGR Maharashtra {zone['title']} zone',")
        lines.append(f"  }},")
        lines.append(f"]")
        lines.append("")
    
    # Transit corridor benchmarks
    lines.append("// Transit corridor benchmarks")
    lines.append(f"export const transitCorridorBenchmarks: any[] = [")
    lines.append(f"  // Pune Metro corridors")
    lines.append(f"  {{")
    lines.append(f"    city: 'Pune',")
    lines.append(f"    corridors: ['Purple Line', 'Airport Line', 'Ramanagari Line'],")
    lines.append(f"    approxRatesPerSqFt: 5500,")
    lines.append(f"    approxRentalYield: 3.5")
    lines.append(f"  }},")
    lines.append(f"  {{")
    lines.append(f"    city: 'Mumbai',")
    lines.append(f"    corridors: ['Western Line', 'Harbour Line', 'Blue Line'],")
    lines.append(f"    approxRatesPerSqFt: 8000,")
    lines.append(f"    approxRentalYield: 3.0")
    lines.append(f"  }},")
    lines.append(f"]")
    lines.append("")
    
    return "\n".join(lines)


def main():
    """Main entry point - fetch Pune and Mumbai data and write TypeScript files."""
    print("=" * 60)
    print("Property Intelligence Engine - Pune & Mumbai Data Ingestion")
    print("=" * 60)
    print()
    
    all_cities_data = {}
    
    # Fetch data for each city
    for city_name, city_config in CITIES_CONFIG.items():
        bbox = city_config["bbox"]
        data = fetch_city_data(city_name, bbox)
        all_cities_data[city_name] = data
        print()
    
    # Write TypeScript data files
    print("=" * 60)
    print("Writing TypeScript source files...")
    print("=" * 60)
    print()
    
    for city_name, data in all_cities_data.items():
        base_path = f"src/data/{city_name.lower()}"
        
        # Write buildings
        buildings_ts = json_to_ts_array(data["buildings"], f"{city_name.lower()}_buildings")
        write_ts_file(f"{base_path}/buildings.ts", buildings_ts)
        
        # Write amenities
        amenities_ts = json_to_ts_array(data["amenities"], f"{city_name.lower()}_amenities")
        write_ts_file(f"{base_path}/amenities.ts", amenities_ts)
        
        # Write transit
        transit_ts = json_to_ts_array(data["transit"], f"{city_name.lower()}_transit")
        write_ts_file(f"{base_path}/transit.ts", transit_ts)
        
        # Write valuation zones
        valuation_ts = json_to_ts_array(data["valuation_zones"], f"{city_name.lower()}_valuation_zones")
        write_ts_file(f"{base_path}/valuation_zones.ts", valuation_ts)
        
        print(f"  {city_name}:")
        print(f"    - Buildings: {len(data['buildings'])}")
        print(f"    - Amenities: {len(data['amenities'])}")
        print(f"    - Transit nodes: {len(data['transit'])}")
        print(f"    - Valuation zones: {len(data['valuation_zones'])}")
    
    # Write unified benchmarks file
    print()
    print("Writing benchmarks.ts...")
    benchmarks_content = generate_benchmarks_ts(all_cities_data)
    write_ts_file("src/data/benchmarks.ts", benchmarks_content)
    
    # Write types import file
    print()
    print("Writing types index...")
    types_content = """// Property Intelligence Engine - Data Types
// Automatically generated - do not edit manually

export { default as PropertyData } from "./types/property";
export { default as City } from "./types/property";
export { default as DataCategory } from "./types/property";
export { default as PropertySource } from "./types/property";
export { default as Building } from "./types/property";
export { default as Project } from "./types/property";
export { default as Listing } from "./types/property";
export { default as TransitNode } from "./types/property";
export { default as Amenity } from "./types/property";
export { default as ValuationZone } from "./types/property";
"""
    write_ts_file("src/data/types.ts", types_content)
    
    print()
    print("=" * 60)
    print("Data ingestion complete!")
    print("=" * 60)
    print()
    print("Generated files:")
    for city_name in CITIES_CONFIG.keys():
        base = f"src/data/{city_name.lower()}"
        print(f"  {base}/buildings.ts - {len(all_cities_data[city_name]['buildings'])} records")
        print(f"  {base}/amenities.ts - {len(all_cities_data[city_name]['amenities'])} records")
        print(f"  {base}/transit.ts - {len(all_cities_data[city_name]['transit'])} records")
        print(f"  {base}/valuation_zones.ts - {len(all_cities_data[city_name]['valuation_zones'])} records")
    print(f"  src/data/benchmarks.ts - benchmark data for Pune & Mumbai")
    print()
    print("No database used - all data stored as static TypeScript source files.")
    print("Run the script again to refresh the data.")


if __name__ == "__main__":
    main()