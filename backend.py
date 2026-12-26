"""
Backend API for Property Intelligence Engine - Zone Manager & Multi-Source Connectors
Handles dynamic on-demand zone loading, Overpass mirror failover, and SQLite + R-Tree database.
"""

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import json
import sqlite3
import math
import os
from datetime import datetime, timedelta
from typing import Optional, List, Dict, Any
import uvicorn

app = FastAPI(title="Property Intelligence Engine API", version="2.0.0")

# Enable CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Database path
DB_PATH = os.getenv("PROPERTY_DB_PATH", r"C:\Users\Mritunjay Singh\.gemini\antigravity\brain\dfc2ac85-0251-46c3-84d6-2f0bf199f74e\scratch\data\projects.db")

# In-flight tile locks to prevent duplicate scrapes
_tile_to_job: Dict[str, str] = {}

# ===== Database Initialization =====

def get_db():
    """Get database connection with R-Tree spatial index."""
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn

def init_db():
    """Initialize the database with required tables and spatial indexes."""
    conn = get_db()
    cursor = conn.cursor()
    
    # Create properties table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS properties (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source VARCHAR(50) NOT NULL,
            property_type VARCHAR(50),
            name TEXT,
            address TEXT,
            ward TEXT,
            pincode TEXT,
            latitude REAL,
            longitude REAL,
            bbox_text TEXT,
            rera_id TEXT,
            property_age_years INTEGER,
            carpet_sqft REAL,
            builtup_sqft REAL,
            price_per_sqft REAL,
            asking_price REAL,
            monthly_rent REAL,
            security_deposit REAL,
            maintenance REAL,
            floors INTEGER,
            total_units INTEGER,
            floor_number INTEGER,
            furnishing VARCHAR(50),
            facing VARCHAR(50),
            age_of_property INTEGER,
            photos JSON,
            floor_plans JSON,
            raw_payload JSON,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    
    # Create R-Tree spatial index for bounding box queries
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS idx_properties_geom(
            id INTEGER,
            xmin REAL,
            xmax REAL,
            ymin REAL,
            ymax REAL
        )
    """)
    
    # Create index for pincode lookups
    cursor.execute("""
        CREATE INDEX IF NOT EXISTS idx_properties_pincode ON properties(pincode)
    """)
    
    # Create index for source lookups
    cursor.execute("""
        CREATE INDEX IF NOT EXISTS idx_properties_source ON properties(source)
    """)
    
    # Create zone_tiles table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS zone_tiles (
            tile_id VARCHAR(100) PRIMARY KEY,
            bbox_text TEXT NOT NULL,
            city VARCHAR(100),
            zoom_level REAL DEFAULT 0,
            last_fetched TIMESTAMP,
            freshness_ttl INTEGER DEFAULT 86400,  -- 24 hours in seconds
            status VARCHAR(50) DEFAULT 'cached',
            record_count INTEGER DEFAULT 0,
            source_count INTEGER DEFAULT 0
        )
    """)
    
    # Create price_history table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS price_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            property_id INTEGER,
            price REAL,
            price_date DATE,
            source VARCHAR(50),
            FOREIGN KEY (property_id) REFERENCES properties(id)
        )
    """)
    
    # Create amenities table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS amenities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            property_id INTEGER,
            amenity_type VARCHAR(100),
            amenity_name VARCHAR(200),
            distance_km REAL,
            source VARCHAR(50),
            FOREIGN KEY (property_id) REFERENCES properties(id)
        )
    """)
    
    # Create projects table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS projects (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            rera_id TEXT UNIQUE,
            project_name TEXT,
            promoter_name TEXT,
            landowner_name TEXT,
            status VARCHAR(100),
            registration_date DATE,
            completion_date DATE,
            revised_completion DATE,
            total_towers INTEGER,
            total_floors INTEGER,
            total_units INTEGER,
            approved_fsi REAL,
            litigation_count INTEGER DEFAULT 0,
            complaints_count INTEGER DEFAULT 0,
            bank_loans JSON,
            raw_rera_payload JSON,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    """)
    
    # Create source_catalog table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS source_catalog (
            source_name VARCHAR(100) PRIMARY KEY,
            category VARCHAR(100),
            endpoint VARCHAR(500),
            status VARCHAR(50) DEFAULT 'inactive',
            last_checked TIMESTAMP,
            connector_config, JSON,
            enabled BOOLEAN DEFAULT TRUE
        )
    )
    
    # Create in-flight jobs table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS inflight_jobs (
            tile_id VARCHAR(100) PRIMARY KEY,
            status VARCHAR(50) DEFAULT 'pending',
            started_at TIMESTAMP,
            completed_at TIMESTAMP,
            records_added INTEGER DEFAULT 0
        )
    )
    
    conn.commit()
    conn.close()
    print("Database initialized successfully")


init_db()

# ===== Models =====

class BBox(BaseModel):
    """Bounding box: [south, west, north, east]"""
    south: float
    west: float  
    north: float
    east: float

class TileRequest(BaseModel):
    """Request for a tile/zone."""
    bbox: BBox
    zoom: float = 11
    city: str = "pune"
    force: bool = False

class ZoneStatus(BaseModel):
    """Status of a zone tile."""
    tile_id: str
    bbox: List[float]
    city: str
    zoom: float
    status: str  # cached, stale, fetching, complete
    record_count: int = 0
    source_count: int = 0
    last_fetched: Optional[str] = None

# ===== Overpass Utilities =====

OVERPASS_MIRRORS = [
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]

last_request_time = 0
MIN_REQUEST_INTERVAL = 1.0

def throttle():
    """Rate limit requests to avoid Overpass 429 errors."""
    global last_request_time
    elapsed = __import__('time').time() - last_request_time
    if elapsed < MIN_REQUEST_INTERVAL:
        import time
        time.sleep(MIN_REQUEST_INTERVAL - elapsed)
    last_request_time = __import__('time').time()

def query_overpass(bbox_query: str, retries: int = 3) -> Optional[dict]:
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
                import urllib.parse
                import urllib.request
                body = urllib.parse.urlencode({"data": query}).encode()
                req = urllib.request.Request(mirror, data=body,
                    headers={"User-Agent": "Property-Intelligence/2.0"})
                raw = urllib.request.urlopen(req, timeout=120).read()
                return json.loads(raw)
            except Exception as e:
                if e.code == 429 and attempt < retries - 1:
                    wait_time = 2 ** attempt * 5
                    print(f"Rate limited by {mirror}, waiting {wait_time}s...")
                    time.sleep(wait_time)
                    continue
                elif e.code in (502, 503, 504):
                    print(f"Server error from {mirror}: {e.code}, retrying...")
                    time.sleep(2 ** attempt)
                    continue
                else:
                    print(f"Error from {mirror}: {type(e).__name__}: {e}")
                    continue
    
    print("All Overpass mirrors failed after retries")
    return None

def generate_micro_tiles(bbox: List[float], tile_size_km: float = 2) -> List[List[float]]:
    """
    Split a bounding box into 2km x 2km micro-tiles.
    
    bbox: [south, west, north, east]
    returns: list of [south, west, north, east] micro-tiles
    """
    south, west, north, east = bbox
    
    import math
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

# ===== Zone Manager =====

def create_tile_id(bbox: BBox, zoom: float) -> str:
    """Create a unique tile ID from bounding box and zoom level."""
    # Hash the bbox and zoom to create a unique identifier
    bbox_str = f"{bbox.south},{bbox.west},{bbox.north},{bbox.east}:{zoom}"
    return hashlib.md5(bbox_str.encode()).hexdigest()[:16]

def check_tile_cache(tile_id: str, force: bool = False) -> Dict[str, Any]:
    """Check if tile data is in cache and still fresh."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute(
        "SELECT * FROM zone_tiles WHERE tile_id = ?",
        (tile_id,)
    )
    row = cursor.fetchone()
    conn.close()
    
    if row and not force:
        tile_id_db, bbox_text, city, zoom_level, last_fetched, freshness_ttl, status, record_count, source_count = row
        
        # Check freshness
        if last_fetched:
            fetched_time = datetime.fromisoformat(last_fetched)
            age_seconds = (datetime.now() - fetched_time).total_seconds()
            if age_seconds < freshness_ttl:
                return {
                    "in_cache": True,
                    "status": status,
                    "record_count": record_count,
                    "source_count": source_count,
                    "age_seconds": age_seconds,
                    "is_fresh": age_seconds < freshness_ttl
                }
    
    return {
        "in_cache": False,
        "status": "stale" if not force else "fetching",
        "record_count": 0,
        "source_count": 0,
        "age_seconds": 0,
        "is_fresh": False
    }

def update_tile_cache(tile_id: str, bbox: List[float], city: str, 
                      zoom: float, status: str, record_count: int, 
                      source_count: int):
    """Update tile cache in database."""
    conn = get_db()
    cursor = conn.cursor()
    
    now = datetime.now().isoformat()
    
    cursor.execute("""
        INSERT OR REPLACE INTO zone_tiles (tile_id, bbox_text, city, zoom_level, 
            last_fetched, freshness_ttl, status, record_count, source_count)
        VALUES (?, ?, ?, ?, ?, 86400, ?, ?, ?)
    """, (tile_id, json.dumps(bbox), city, zoom, now, status, record_count, source_count))
    
    conn.commit()
    conn.close()

# ===== Multi-Source Connectors =====

def fetch_overpass_buildings(bbox: BBox) -> List[Dict]:
    """Fetch buildings from OpenStreetMap Overpass API."""
    import math
    south, west, north, east = bbox.south, bbox.west, bbox.north, bbox.east
    bbox_str = f"{south},{west},{north},{east}"
    
    result = query_overpass(bbox_str)
    if not result:
        return []
    
    buildings = []
    for element in result.get("elements", []):
        if element.get("type") in ("node", "way") and "tags" in element:
            tags = element["tags"]
            if tags.get("building") in ("yes", "apartments", "residential", "commercial", "hotel"):
                building = {
                    "source": "openstreetmap",
                    "type": element["type"],
                    "id": element["id"],
                    "tags": tags,
                    "name": tags.get("name", ""),
                }
                
                if element["type"] == "node":
                    building["lat"] = element["lat"]
                    building["lon"] = element["lon"]
                elif element["type"] == "way":
                    coords = element.get("geometry", [])
                    if coords:
                        lons = [c[0] for c in coords]
                        lats = [c[1] for c in coords]
                        building["centroid_lat"] = sum(lats) / len(lats) if lats else None
                        building["centroid_lon"] = sum(lons) / len(lons) if lons else None
                
                buildings.append(building)
    
    return buildings

def fetch_rera_projects(locality: str = "", pincode: str = "") -> List[Dict]:
    """Fetch RERA projects for a given locality/pincode."""
    # This is a stub - in production would connect to MahaRERA API
    # For now, return empty list and let the UI show placeholder
    return []

def fetch_property_listings(bbox: BBox, portal: str = "magicbricks") -> List[Dict]:
    """Fetch property listings from various portals."""
    # This is a stub - in production would connect to MagicBricks, 99acres, etc.
    return []

def fetch_geospatial_data(bbox: BBox) -> Dict[str, Any]:
    """Fetch geospatial data: elevations, flood risk, connectivity."""
    south, west, north, east = bbox.south, bbox.west, bbox.north, bbox.east
    
    # Query Open-Elevation API for elevation data
    # Query municipal data for ward boundaries, etc.
    # This is a stub implementation
    return {
        "elevation_data": [],
        "flood_risk": "low",  # Would be calculated from water body proximity
        "connectivity": {
            "metro_distance_km": None,
            "railway_distance_km": None,
            "highway_distance_km": None,
            "airport_distance_km": None
        }
    }

# ===== API Endpoints =====

@app.get("/api/health")
async def health_check():
    """Health check endpoint."""
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) FROM properties")
    prop_count = cursor.fetchone()[0]
    cursor.execute("SELECT COUNT(*) FROM zone_tiles")
    tile_count = cursor.fetchone()[0]
    cursor.execute("SELECT COUNT(*) FROM source_catalog")
    source_count = cursor.fetchone()[0]
    conn.close()
    
    return {
        "status": "healthy",
        "database": "connected",
        "properties_cached": prop_count,
        "zone_tiles": tile_count,
        "active_sources": source_count,
        "version": "2.0.0"
    }

@app.post("/api/zones/load")
async def load_zone(request: TileRequest):
    """Load data for a specific zone/bounding box."""
    import hashlib
    
    # Create tile ID
    bbox = request.bbox
    tile_id = create_tile_id(bbox, request.zoom)
    
    # Check if already loading (in-flight lock)
    if tile_id in _tile_to_job and not request.force:
        # Return existing job status
        conn = get_db()
        cursor = conn.cursor()
        cursor.execute("SELECT status, records_added FROM inflight_jobs WHERE tile_id = ?", (tile_id,))
        row = cursor.fetchone()
        conn.close()
        
        if row:
            return {
                "tile_id": tile_id,
                "status": row[0],
                "records_added": row[1],
                "message": "Job already in progress, waiting for completion"
            }
    
    # Check cache freshness
    cache_status = check_tile_cache(tile_id, force=request.force)
    
    if cache_status["in_cache"] and not request.force:
        return {
            "tile_id": tile_id,
            "status": "cached",
            "message": "Data loaded from cache",
            "record_count": cache_status["record_count"],
            "source_count": cache_status["source_count"]
        }
    
    # Mark tile as in-flight
    _tile_to_job[tile_id] = "active"
    conn = get_db()
    cursor = conn.cursor()
    cursor.execute("""
        INSERT OR REPLACE INTO inflight_jobs (tile_id, status, started_at)
        VALUES (?, 'fetching', datetime('now'))
    """, (tile_id,))
    conn.commit()
    conn.close()
    
    # Fetch data from all sources in parallel
    import asyncio
    
    async def fetch_all_sources():
        # Run sync functions in thread pool
        loop = asyncio.get_event_loop()
        
        # 1. Overpass buildings
        overpass_tasks = [
            loop.run_in_executor(None, fetch_overpass_buildings, bbox)
        ]
        
        # 2. RERA projects
        rera_tasks = [
            loop.run_in_executor(None, fetch_rera_projects, request.city, request.bbox.pincode if hasattr(request.bbox, 'pincode') else "")
        ]
        
        # 3. Property listings
        listing_tasks = [
            loop.run_in_executor(None, fetch_property_listings, bbox, "magicbricks")
        ]
        
        # 4. Geospatial data
        geo_tasks = [
            loop.run_in_executor(None, fetch_geospatial_data, bbox)
        ]
        
        results = await asyncio.gather(*overpass_tasks, *rera_tasks, *listing_tasks, *geo_tasks)
        
        return results
    
    try:
        results = await fetch_all_sources()
        
        # Process and store results
        processed = process_fetch_results(tile_id, bbox, request.city, request.zoom, results)
        
        # Update tile cache
        update_tile_cache(tile_id, [bbox.south, bbox.west, bbox.north, bbox.east], 
                         request.city, request.zoom, "complete", 
                         processed["record_count"], processed["source_count"])
        
        # Release in-flight lock
        if tile_id in _tile_to_job:
            del _tile_to_job[tile_id]
        
        # Update in-flight jobs status
        conn = get_db()
        cursor = conn.cursor()
        cursor.execute("""
            UPDATE inflight_jobs SET status = 'completed', completed_at = datetime('now'), records_added = ?
            WHERE tile_id = ?
        """, (processed["record_count"], tile_id))
        conn.commit()
        conn.close()
        
        return {
            "tile_id": tile_id,
            "status": "complete",
            "message": f"Loaded {processed['record_count']} records from {processed['source_count']} sources",
            "record_count": processed["record_count"],
            "source_count": processed["source_count"],
            "data_sources": processed["sources_loaded"]
        }
        
    except Exception as e:
        # Release in-flight lock on error
        if tile_id in _tile_to_job:
            del _tile_to_job[tile_id]
        
        # Update in-flight jobs status to failed
        try:
            conn = get_db()
            cursor = conn.cursor()
            cursor.execute("""
                UPDATE inflight_jobs SET status = 'failed', completed_at = datetime('now')
                WHERE tile_id = ?
            """, (tile_id,))
            conn.commit()
            conn.close()
        except:
            pass
        
        raise HTTPException(status_code=500, detail=f"Error loading zone: {str(e)}")

def process_fetch_results(tile_id: str, bbox: BBox, city: str, zoom: float,
                         results: tuple) -> Dict[str, Any]:
    """Process results from all data sources and store in database."""
    import json as json_mod
    
    overpass_results, rera_results, listing_results, geo_results = results
    
    conn = get_db()
    cursor = conn.cursor()
    
    total_records = 0
    sources_used = []
    
    # 1. Process Overpass buildings
    if overpass_results:
        for building in overpass_results:
            try:
                # Extract relevant fields
                props = {
                    "source": "openstreetmap",
                    "property_type": building.get("tags", {}).get("building", "unknown"),
                    "name": building.get("name", ""),
                    "address": building.get("tags", {}).get("addr:street", ""),
                    "ward": "",  # Would need ward lookup
                    "pincode": "",  # Would need pincode lookup
                    "latitude": building.get("lat") or building.get("centroid_lat"),
                    "longitude": building.get("lon") or building.get("centroid_lon"),
                    "bbox_text": f"{bbox.south},{bbox.west},{bbox.north},{bbox.east}",
                    "rera_id": "",
                    "property_age_years": 0,
                    "carpet_sqft": 0,
                    "builtup_sqft": 0,
                    "price_per_sqft": 0,
                    "asking_price": 0,
                    "monthly_rent": 0,
                    "security_deposit": 0,
                    "maintenance": 0,
                    "floors": 1,
                    "total_units": 1,
                    "floor_number": 0,
                    "furnishing": "",
                    "facing": "",
                    "age_of_property": 0,
                    "photos": json_mod.dumps({}),
                    "floor_plans": json_mod.dumps({}),
                    "raw_payload": json_mod.dumps(building)
                }
                
                cursor.execute("""
                    INSERT INTO properties (source, property_type, name, address, ward, pincode,
                        latitude, longitude, bbox_text, rera_id, property_age_years,
                        carpet_sqft, builtup_sqft, price_per_sqft, asking_price,
                        monthly_rent, security_deposit, maintenance, floors,
                        total_units, floor_number, furnishing, facing, age_of_property,
                        photos, floor_plans, raw_payload, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
                """, tuple(props.values()))
                
                total_records += 1
            except Exception as e:
                print(f"Error processing Overpass building: {e}")
        
        sources_used.append("openstreetmap")
    
    # 2. Process RERA projects
    if rera_results:
        for project in rera_results:
            try:
                raw_payload = json_mod.dumps(project) if isinstance(project, dict) else project
                
                cursor.execute("""
                    INSERT OR REPLACE INTO projects (rera_id, project_name, promoter_name,
                        landowner_name, status, registration_date, completion_date,
                        revised_completion, total_towers, total_floors, total_units,
                        approved_fsi, litigation_count, complaints_count, bank_loans,
                        raw_rera_payload, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
                """, (
                    project.get("rera_id", ""),
                    project.get("project_name", ""),
                    project.get("promoter_name", ""),
                    project.get("landowner_name", ""),
                    project.get("status", ""),
                    project.get("registration_date", ""),
                    project.get("completion_date", ""),
                    project.get("revised_completion", ""),
                    project.get("total_towers", 0),
                    project.get("total_floors", 0),
                    project.get("total_units", 0),
                    project.get("approved_fsi", 0),
                    project.get("litigation_count", 0),
                    project.get("complaints_count", 0),
                    json_mod.dumps(project.get("bank_loans", [])),
                    raw_payload
                ))
                
                total_records += 1
            except Exception as e:
                print(f"Error processing RERA project: {e}")
        
        sources_used.append("rera")
    
    # 3. Process property listings
    if listing_results:
        for listing in listing_results:
            try:
                raw_payload = json_mod.dumps(listing) if isinstance(listing, dict) else listing
                
                cursor.execute("""
                    INSERT INTO properties (source, property_type, name, address, ward, pincode,
                        latitude, longitude, bbox_text, rera_id, property_age_years,
                        carpet_sqft, builtup_sqft, price_per_sqft, asking_price,
                        monthly_rent, security_deposit, maintenance, floors,
                        total_units, floor_number, furnishing, facing, age_of_property,
                        photos, floor_plans, raw_payload, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
                """, (
                    listing.get("source", "unknown"),
                    listing.get("property_type", ""),
                    listing.get("title", ""),
                    listing.get("address", ""),
                    listing.get("ward", ""),
                    listing.get("pincode", ""),
                    listing.get("latitude"),
                    listing.get("longitude"),
                    f"{bbox.south},{bbox.west},{bbox.north},{bbox.east}",
                    listing.get("rera_id", ""),
                    listing.get("age_years", 0),
                    listing.get("carpet_sqft", 0),
                    listing.get("builtup_sqft", 0),
                    listing.get("price_per_sqft", 0),
                    listing.get("asking_price", 0),
                    listing.get("monthly_rent", 0),
                    listing.get("security_deposit", 0),
                    listing.get("maintenance", 0),
                    listing.get("floors", 1),
                    listing.get("total_units", 1),
                    listing.get("floor_number", 0),
                    listing.get("furnishing", ""),
                    listing.get("facing", ""),
                    listing.get("age_of_property", 0),
                    json_mod.dumps(listing.get("photos", [])),
                    json_mod.dumps(listing.get("floor_plans", [])),
                    raw_payload
                ))
                
                total_records += 1
            except Exception as e:
                print(f"Error processing listing: {e}")
        
        sources_used.append("listings")
    
    # 4. Process geospatial data
    if geo_results:
        # Store geospatial summary
        conn.execute("""
            INSERT INTO amenities (property_id, amenity_type, amenity_name, distance_km, source)
            VALUES (?, ?, ?, ?, ?)
        """, (0, "geospatial_summary", json_mod.dumps(geo_results), 0, "geospatial"))
        
        total_records += 1
        sources_used.append("geospatial")
    
    conn.commit()
    
    # Get total record count from database for this tile
    cursor.execute("""
        SELECT COUNT(*) FROM properties 
        WHERE bbox_text = ?
    """, (f"{bbox.south},{bbox.west},{bbox.north},{bbox.east}",))
    db_count = cursor.fetchone()[0]
    
    conn.close()
    
    return {
        "record_count": db_count,
        "source_count": len(sources_used),
        "sources_loaded": sources_used
    }

@app.post("/api/zones/force-sync")
async def force_sync_zone(bbox: BBox, city: str = "pune", zoom: float = 11):
    """Force sync a zone at any zoom level or by typing city/pincode."""
    return await load_zone(TileRequest(bbox=bbox, zoom=zoom, city=city, force=True))

@app.get("/api/zones/{city}")
async def get_zone_data(city: str, zoom: float = 11, force: bool = False):
    """Get zone data for a city at specified zoom level."""
    from fastapi import Query
    
    # Get bbox for city from cities.json
    cities_path = r"C:\Users\Mritunjay Singh\.gemini\antigravity\brain\dfc2ac85-0251-46c3-84d6-2f0bf199f74e\scratch\data\cities.json"
    
    if os.path.exists(cities_path):
        with open(cities_path, 'r') as f:
            cities = json.load(f)
        
        if city in cities:
            bbox = cities[city]["bbox"]  # [south, west, north, east]
            tile_id = create_tile_id(
                type('BBox', (), {'south': bbox[0], 'west': bbox[1], 'north': bbox[2], 'east': bbox[3]})(),
                zoom
            )
        else:
            # Default to Pune bbox
            bbox = [18.5204, 73.8567, 18.6507, 73.9947]  # Pune approximate
            tile_id = create_tile_id(
                type('BBox', (), {'south': bbox[0], 'west': bbox[1], 'north': bbox[2], 'east': bbox[3]})(),
                zoom
            )
    else:
        # Default Pune bbox
        bbox = [18.5204, 73.8567, 18.6507, 73.9947]
        tile_id = create_tile_id(
            type('BBox', (), {'south': bbox[0], 'west': bbox[1], 'north': bbox[2], 'east': bbox[3]})(),
            zoom
        )
    else:
        tile_id = hashlib.md5(f"{city}:{zoom}".encode()).hexdigest()[:16]
    
    # Check cache
    cache_status = check_tile_cache(tile_id, force=force)
    
    if cache_status["in_cache"]:
        return {
            "tile_id": tile_id,
            "status": "cached",
            "message": "Data loaded from cache",
            "record_count": cache_status["record_count"],
            "source_count": cache_status["source_count"],
            "city": city,
            "zoom": zoom,
            "bbox": bbox
        }
    
    # If not cached or force requested, trigger load
    # For now, return what's available
    conn = get_db()
    cursor = conn.cursor()
    
    # Search for properties in this bbox using rough containment
    # Note: This is a simplified query; real implementation would use spatial SQL
    cursor.execute("""
        SELECT COUNT(*) FROM properties 
        WHERE latitude BETWEEN ? AND ? 
        AND longitude BETWEEN ? AND ?
    """, (bbox[0], bbox[2], bbox[1], bbox[3]))
    
    prop_count = cursor.fetchone()[0]
    
    # Get sample properties
    cursor.execute("""
        SELECT id, name, property_type, latitude, longitude, source, asking_price
        FROM properties 
        WHERE latitude BETWEEN ? AND ? 
        AND longitude BETWEEN ? AND ?
        LIMIT 20
    """, (bbox[0], bbox[2], bbox[1], bbox[3]))
    
    properties = cursor.fetchall()
    conn.close()
    
    prop_details = []
    for p in properties:
        prop_details.append({
            "id": p[0],
            "name": p[1],
            "property_type": p[2],
            "latitude": p[3],
            "longitude": p[4],
            "source": p[5],
            "asking_price": p[6]
        })
    
    return {
        "tile_id": tile_id,
        "status": "partial",
        "message": "Zone data loading - fetching from available sources",
        "record_count": prop_count,
        "source_count": 0,
        "city": city,
        "zoom": zoom,
        "bbox": bbox,
        "sample_properties": prop_details
    }

@app.get("/api/properties")
async def list_properties(
    pincode: str = Query(None),
    property_type: str = Query(None),
    source: str = Query(None),
    limit: int = 50,
    offset: int = 0
):
    """List properties with optional filters."""
    conn = get_db()
    cursor = conn.cursor()
    
    # Build query based on filters
    query = "SELECT id, name, property_type, latitude, longitude, ward, pincode, source, asking_price, raw_payload FROM properties WHERE 1=1"
    params = []
    
    if pincode:
        query += " AND pincode LIKE ?"
        params.append(f"%{pincode}%")
    
    if property_type:
        query += " AND property_type LIKE ?"
        params.append(f"%{property_type}%")
    
    if source:
        query += " AND source LIKE ?"
        params.append(f"%{source}%")
    
    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?"
    params.extend([limit, offset])
    
    cursor.execute(query, params)
    rows = cursor.fetchall()
    
    # Get total count
    count_query = "SELECT COUNT(*) FROM properties WHERE 1=1"
    count_params = []
    
    if pincode:
        count_query += " AND pincode LIKE ?"
        count_params.append(f"%{pincode}%")
    
    if property_type:
        count_query += " AND property_type LIKE ?"
        count_params.append(f"%{property_type}%")
    
    if source:
        count_query += " AND source LIKE ?"
        count_params.append(f"%{source}%")
    
    cursor.execute(count_query, count_params)
    total = cursor.fetchone()[0]
    
    conn.close()
    
    properties = []
    for row in rows:
        properties.append({
            "id": row[0],
            "name": row[1],
            "property_type": row[2],
            "latitude": row[3],
            "longitude": row[4],
            "ward": row[5],
            "pincode": row[6],
            "source": row[7],
            "asking_price": row[8],
            "raw_payload": json.loads(row[9]) if row[9] else {}
        })
    
    return {
        "properties": properties,
        "total": total,
        "limit": limit,
        "offset": offset
    }

@app.get("/api/properties/{property_id}")
async def get_property(property_id: int):
    """Get detailed property information by ID."""
    conn = get_db()
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT id, name, property_type, address, ward, pincode,
            latitude, longitude, bbox_text, rera_id, property_age_years,
            carpet_sqft, builtup_sqft, price_per_sqft, asking_price,
            monthly_rent, security_deposit, maintenance, floors,
            total_units, floor_number, furnishing, facing, age_of_property,
            photos, floor_plans, raw_payload, created_at, updated_at
        FROM properties WHERE id = ?
    """, (property_id,))
    
    row = cursor.fetchone()
    conn.close()
    
    if not row:
        raise HTTPException(status_code=404, detail="Property not found")
    
    columns = [desc[0] for desc in cursor.description]
    property_dict = dict(zip(columns, row))
    
    # Parse JSON fields
    json_fields = ["photos", "floor_plans", "raw_payload"]
    for field in json_fields:
        if property_dict.get(field):
            try:
                property_dict[field] = json.loads(property_dict[field])
            except:
                property_dict[field] = property_dict[field]
    
    return property_dict

@app.get("/api/igr/fetch")
async def fetch_igr_data(locale: str = "maharashtra"):
    """Fetch IGR (India Government Records) data for valuation rates."""
    # This would connect to the local esearchigr FastAPI service
    # or scrape the IGR Maharashtra website
    return {
        "status": "not_implemented",
        "message": "IGR data fetching endpoint - would connect to local esearchigr service",
        "locale": locale
    }

@app.get("/api/rera/status/{locality}")
async def get_rera_status(locality: str):
    """Get RERA project status for a locality."""
    projects = fetch_rera_projects(locality=locality)
    return {
        "locality": locality,
        "projects": projects,
        "count": len(projects)
    }

# ===== Startup =====

@app.on_event("startup")
async def startup_event():
    """Run on startup."""
    print("Property Intelligence Engine API starting up...")
    # Initialize any needed resources
    # Could load source catalog, check connector status, etc.
    print("API ready. Visit http://127.0.0.1:8765/docs for documentation")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")