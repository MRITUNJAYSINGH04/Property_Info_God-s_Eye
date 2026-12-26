"""Fetch residential areas and building footprints for a city bbox from Overpass, with mirror failover and micro-tile chunking.

usage: python osm_fetch.py <city> -> out/<city>/osm_buildings.geojson
"""
import json
import pathlib
import sys
import time
import urllib.parse
import urllib.request
import math

ROOT = pathlib.Path(__file__).parent
CACHE = ROOT / "cache" / "osm"
OUT = ROOT / "out"
CITIES = json.loads((ROOT.parent / "data" / "cities.json").read_text())

# Overpass mirrors with fallback order (primary to backup)
OVERPASS_MIRRORS = [
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]

# Rate limiting: max 1 request per second per mirror to avoid 429 errors
last_request_time = 0
MIN_REQUEST_INTERVAL = 1.0  # seconds


def throttle():
    """Rate limit requests to avoid Overpass 429 errors."""
    global last_request_time
    elapsed = time.time() - last_request_time
    if elapsed < MIN_REQUEST_INTERVAL:
        time.sleep(MIN_REQUEST_INTERVAL - elapsed)
    last_request_time = time.time()


def query_overpass(bbox_query, retries=3):
    """
    Query Overpass API with mirror failover and retry logic.
    
    bbox_query: string in format "south,west,north,east"
    returns: parsed JSON response or None
    """
    # Standard Overpass query for buildings and key POIs
    query = f'''
    [out:json][timeout:120];
    (
      way["building"]({bbox_query});
      node["building"]({bbox_query});
    );
    out meta;
    '''
    
    for attempt in range(retries):
        for mirror in OVERPASS_MIRRORS:
            throttle()
            try:
                body = urllib.parse.urlencode({"data": query}).encode()
                req = urllib.request.Request(mirror, data=body,
                    headers={"User-Agent": "flat-finder/1.0 (educational research)"})
                raw = urllib.request.urlopen(req, timeout=120).read()
                return json.loads(raw)
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    # Rate limited - exponential backoff
                    wait_time = 2 ** attempt * 5
                    print(f"Rate limited by {mirror}, waiting {wait_time}s...")
                    time.sleep(wait_time)
                    continue
                elif e.code in (502, 503, 504):
                    # Server errors - retry with different mirror
                    print(f"Server error from {mirror}: {e.code}, retrying...")
                    time.sleep(2 ** attempt)
                    continue
                else:
                    raise
            except Exception as e:
                print(f"Error from {mirror}: {type(e).__name__}: {e}")
                continue
    
    print("All Overpass mirrors failed after retries")
    return None


def generate_micro_tiles(bbox, tile_size_km=2):
    """
    Split a bounding box into 2km x 2km micro-tiles.
    
    bbox: [south, west, north, east]
    returns: list of [south, west, north, east] micro-tiles
    """
    south, west, north, east = bbox
    
    # Calculate approximate degrees per km at mid-latitude
    mid_lat = (south + north) / 2
    deg_per_lon_km = 111.32 * math.cos(math.radians(mid_lat))
    deg_per_lat_km = 110.57
    
    tile_lon = tile_size_km / deg_per_lon_km
    tile_lat = tile_size_km / deg_per_lat_km
    
    tiles = []
    
    # Calculate grid dimensions
    lon_range = east - west
    lat_range = north - south
    
    n_tiles_lon = max(1, math.ceil(lon_range / tile_lon))
    n_tiles_lat = max(1, math.ceil(lat_range / tile_lat))
    
    lon_step = lon_range / n_tiles_lon
    lat_step = lat_range / n_tiles_lat
    
    for i in range(n_tiles_lat):
        for j in range(n_tiles_lon):
            tile_south = south + i * lat_step
            tile_west = west + j * lon_step
            tile_north = min(south + (i + 1) * lat_step, north)
            tile_east = min(west + (j + 1) * lon_step, east)
            
            # Only add valid tiles
            if tile_north > tile_south and tile_east > tile_west:
                tiles.append([tile_south, tile_west, tile_north, tile_east])
    
    return tiles


def fetch_buildings_for_tile(bbox):
    """Fetch buildings for a single micro-tile."""
    south, west, north, east = bbox
    bbox_str = f"{south},{west},{north},{east}"
    
    result = query_overpass(bbox_str)
    if result is None:
        return []
    
    buildings = []
    for node in result.get("elements", []):
        if node.get("type") == "node" and "tags" in node:
            tags = node["tags"]
            if tags.get("building") in ("yes", "apartments", "residential", "commercial", "hotel"):
                buildings.append({
                    "type": "node",
                    "id": node["id"],
                    "lat": node["lat"],
                    "lon": node["lon"],
                    "tags": tags
                })
    
    for way in result.get("elements", []):
        if way.get("type") == "way" and "tags" in way:
            tags = way["tags"]
            if tags.get("building") in ("yes", "apartments", "residential", "commercial", "hotel"):
                # Extract coordinates from way
                coords = way.get("geometry", [])
                if coords:
                    building_lon = [c[0] for c in coords]
                    building_lat = [c[1] for c in coords]
                    buildings.append({
                        "type": "way",
                        "id": way["id"],
                        "lon": building_lon,
                        "lat": building_lat,
                        "tags": tags
                    })
    
    return buildings


def fetch_city_buildings(city_name, force=False):
    """
    Fetch all buildings for a city using micro-tile chunking.
    
    city_name: name of the city from cities.json
    force: if True, bypass cache and re-fetch
    """
    if city_name not in CITIES:
        print(f"City {city_name} not in configured cities")
        return []
    
    city_data = CITIES[city_name]
    bbox = city_data["bbox"]  # [south, west, north, east]
    city_out = OUT / city_name
    city_cache = CACHE / city_name
    
    # Check cache unless force flag
    if not force:
        cache_file = city_out / "osm_buildings.geojson"
        if cache_file.exists():
            mtime = cache_file.stat().st_mtime
            age_hours = (time.time() - mtime) / 3600
            if age_hours < 24:  # 24 hour cache
                print(f"Loading cached buildings for {city_name} (age: {age_hours:.1f}h)")
                with open(cache_file, 'r') as f:
                    return json.load(f)["features"]
    
    print(f"Fetching buildings for {city_name} with bbox {bbox}")
    
    # Generate micro-tiles
    tiles = generate_micro_tiles(bbox, tile_size_km=2)
    print(f"Generated {len(tiles)} micro-tiles (2km x 2km each)")
    
    all_buildings = []
    total_tiles = len(tiles)
    
    for idx, tile in enumerate(tiles):
        tile_bbox_str = f"{tile[0]},{tile[1]},{tile[2]},{tile[3]}"
        print(f"  Processing tile {idx+1}/{total_tiles}: {tile_bbox_str}")
        
        buildings = fetch_buildings_for_tile(tile)
        all_buildings.extend(buildings)
        
        # Progress update every 10 tiles
        if (idx + 1) % 10 == 0 or idx == total_tiles - 1:
            print(f"  Found {len(buildings)} buildings so far ({len(all_buildings)} total)")
    
    # Deduplicate buildings by (lat, lon) with tolerance
    seen = set()
    deduplicated = []
    for b in all_buildings:
        key = None
        if b["type"] == "node":
            key = (round(b["lat"], 5), round(b["lon"], 5))
        elif b["type"] == "way":
            # Use centroid for ways
            lats = b["lat"]
            lons = b["lon"]
            if lats and lons:
                key = (round(sum(lats) / len(lats), 5), round(sum(lons) / len(lons), 5))
        
        if key and key not in seen:
            seen.add(key)
            deduplicated.append(b)
        elif not key:
            deduplicated.append(b)
    
    print(f"Total unique buildings: {len(deduplicated)} (from {len(all_buildings)} raw)")
    
    # Create GeoJSON output features
    geojson_features = []
    for b in deduplicated:
        tags = b.get("tags", {})
        geom_type = tags.get("building", "unknown")
        
        if b["type"] == "node":
            geojson_features.append({
                "type": "Feature",
                "geometry": {
                    "type": "Point",
                    "coordinates": [b["lon"], b["lat"]]
                },
                "properties": {
                    "id": b["id"],
                    "building": geom_type,
                    "name": tags.get("name", ""),
                    "addr:street": tags.get("addr:street", ""),
                    "addr:housenumber": tags.get("addr:housenumber", ""),
                    "ele": tags.get("ele", 0),
                    "source": "Overpass"
                }
            })
        elif b["type"] == "way":
            # Convert way to polygon-like feature
            coords = [[lon, lat] for lat, lon in zip(b["lat"], b["lon"])]
            if coords and coords[0] != coords[-1]:
                coords.append(coords[0])  # Close ring
            
            geojson_features.append({
                "type": "Feature",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [coords]
                },
                "properties": {
                    "id": b["id"],
                    "building": geom_type,
                    "name": tags.get("name", ""),
                    "addr:street": tags.get("addr:street", ""),
                    "addr:housenumber": tags.get("addr:housenumber", ""),
                    "ele": tags.get("ele", 0),
                    "source": "Overpass"
                }
            })
    
    print(f"Saved {len(geojson_features)} building features")
    return geojson_features


def main():
    """Main entry point."""
    city_name = sys.argv[1] if len(sys.argv) > 1 else "gurgaon"
    force = "--force" in sys.argv
    
    features = fetch_city_buildings(city_name, force=force)
    print(f"Done! Fetched {len(features)} building features.")


if __name__ == "__main__":
    main()