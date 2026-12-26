/* src/App.tsx - Main Application Component for Property Intelligence Engine */
import { useState, useEffect, useRef } from 'react';
import { MaplibreStyleSource, MaplibreLayer, useMaplibreMap, LayerType } from 'react-maplibre-gl';
import Maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useNavigate } from 'react-router-dom';

// Import styles
import './Map.css';

// Define types
interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

interface Property {
  id: number;
  name: string;
  type: string;
  lat: number;
  lng: number;
  source: string;
  asking_price?: number;
}

interface ZoneState {
  bbox: BBox;
  zoom: number;
  loading: boolean;
  status: 'cached' | 'fetching' | 'complete' | 'error';
  record_count: number;
}

const ACCESS_TOKEN = 'maplibre-gl-accesstoken'; // Use public tokens or own

Maplibregl.accessToken = ACCESS_TOKEN;

function App() {
  const [zone, setZone] = useState<ZoneState>({
    bbox: { south: 18.5, west: 73.8, north: 18.7, east: 74.0 },
    zoom: 11,
    loading: false,
    status: 'cached',
    record_count: 0,
  });
  
  const [showDrawer, setShowDrawer] = useState(false);
  const [selectedProperty, setSelectedProperty] = useState<Property | null>(null);
  const navigate = useNavigate();
  const mapRef = useRef<Maplibregl.Map | null>(null);
  const loadTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const debounceRef = useRef<NodeJS.Timeout | null>(null);

  // Debounced map move end handler
  const handleMoveEnd = (e: any) => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }
    
    debounceRef.current = setTimeout(() => {
      const { center, zoom } = e.target.getCenterAndZoom();
      if (zoom >= 11) {  // Lowered threshold from 14 to 11
        loadZoneFromBounds(center, zoom);
      }
    }, 500); // 500ms debounce
  };

  // Load zone data from bounds
  const loadZoneFromBounds = async (center: [number, number], zoom: number) => {
    setZone(prev => ({ ...prev, loading: true, status: 'fetching' }));
    
    try {
      // Calculate bounding box from center and zoom
      const { bbox } = getBoundsFromCenterZoom(center, zoom);
      setZone(prev => ({ ...prev, bbox }));
      
      // Force sync current view - always load at any zoom level
      await fetchZoneData(bbox, zoom, true);
      setZone(prev => ({ ...prev, loading: false, status: 'complete' }));
    } catch (error) {
      console.error('Error loading zone:', error);
      setZone(prev => ({ ...prev, loading: false, status: 'error' }));
    }
  };

  // Get bounding box from center and zoom
  const getBoundsFromCenterZoom = (center: [number, number], zoom: number) => {
    const [lon, lat] = center;
    
    // Approximate bbox calculation based on zoom level
    const latDelta = 360 / (256 * Math.pow(2, zoom)) * 180 / Math.PI;
    const lonDelta = latDelta / Math.cos(lat * Math.PI / 180);
    
    const south = lat - latDelta / 2;
    const north = lat + latDelta / 2;
    const west = lon - lonDelta / 2;
    const east = lon + lonDelta / 2;
    
    return { south, north, west, east };
  };

  // Fetch zone data from backend API
  const fetchZoneData = async (bbox: BBox, zoom: number, force: boolean) => {
    // Call backend API to load zone data
    const response = await fetch(`/api/zones/load`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        bbox,
        zoom,
        force,
      }),
    });
    
    if (!response.ok) {
      throw new Error(`API error: ${response.status}`);
    }
    
    const data = await response.json();
    setZone(prev => ({
      ...prev,
      record_count: data.record_count || 0,
      status: data.status || 'complete',
    }));
    
    return data;
  };

  // Force sync current view
  const forceSyncView = () => {
    loadZoneFromBounds(zone.bbox, zone.zoom);
  };

  // Search by pincode or locality
  const searchZone = async (query: string) => {
    // Geocode the query to get coordinates
    const geocodeResponse = await fetch(
      `/api/geocode?query=${encodeURIComponent(query)}`
    );
    
    if (!geocodeResponse.ok) {
      throw new Error('Geocode failed');
    }
    
    const geocodeData = await geocodeResponse.json();
    
    if (geocodeData.coordinates) {
      const { lat, lng } = geocodeData.coordinates;
      const zoom = 12; // City level zoom
      
      // Calculate bbox around the point
      const bbox = getBoundsFromCenterZoom([lng, lat], zoom);
      setZone(prev => ({ ...prev, bbox }));
      
      // Force load the zone
      await fetchZoneData(bbox, zoom, true);
      setZone(prev => ({ ...prev, loading: false, status: 'complete' }));
    }
  };

  // Property drawer click handler
  const openPropertyDrawer = (prop: Property) => {
    setSelectedProperty(prop);
    setShowDrawer(true);
    // Navigate to property detail view
    navigate(`/property/${prop.id}`);
  };

  // Close drawer
  const closeDrawer = () => {
    setShowDrawer(false);
    setSelectedProperty(null);
  };

  // Initialize map
  const onMapLoad = useMaplibreMap({
    ref: mapRef,
    style: 'https://api.maptiler.com/maps/streets-v2/style.json?key=' + ACCESS_TOKEN,
    center: [73.95, 18.55],  // Pune center
    zoom: 11,
    pitch: 60,
    bearing: 0,
  }, map => {
    mapRef.current = map;
    
    // Add event listener for move end
    map.on('moveend', handleMoveEnd);
    
    // Add loading status pill
    addLoadingPill(map);
    
    // Add zone tiles layer
    addZoneTilesLayer(map);
  });

  // Add loading status pill to map
  const addLoadingPill = (map: Maplibregl.Map) => {
    // Create a simple HTML div for the status pill
    const pillDiv = document.createElement('div');
    pillDiv.className = 'map-pill loading-pill';
    pillDiv.innerHTML = 'Zone: Loading...';
    pillDiv.style.position = 'absolute';
    pillDiv.style.bottom = '20px';
    pillDiv.style.left = '50%';
    pillDiv.style.transform = 'translateX(-50%)';
    pillDiv.style.background = 'rgba(0, 123, 255, 0.8)';
    pillDiv.style.color = 'white';
    pillDiv.style.padding = '8px 16px';
    pillDiv.style.borderRadius = '20px';
    pillDiv.style.fontSize = '14px';
    pillDiv.style.zIndex = '1000';
    pillDiv.style.pointerEvents = 'none';
    
    map.getCanvas().appendChild(pillDiv);
  };

  // Add zone tiles layer
  const addZoneTilesLayer = (map: Maplibregl.Map) => {
    // Add OSM buildings layer
    map.addSource('osm-buildings', {
      type: 'vector',
      url: 'https://api.maptiler.com/v3/maps/streets-v2/tilesets/osm-buildings?key=' + ACCESS_TOKEN,
    });
    
    map.addLayer({
      id: 'osm-buildings',
      type: 'fill',
      source: 'osm-buildings',
      'source-layer': 'osm-buildings',
      paint: {
        'fill-color': '#ff0000',
        'fill-opacity': 0.6,
      },
    }, 'road');
    
    // Add markers for properties
    map.addSource('properties', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [],
      },
    });
    
    map.addLayer({
      id: 'property-markers',
      type: 'symbol',
      source: 'properties',
      layout: {
        'icon-image': 'marker-15',
        'icon-allow-overlap': true,
      },
    });
  };

  // Handle map clicks to open property drawer
  const handleMapClick = (e: any) => {
    const features = map.queryRenderedFeatures(e.point, {
      layers: ['property-markers'],
    });
    
    if (features.length > 0) {
      const feature = features[0];
      const propertyId = feature.properties?.id;
      if (propertyId) {
        // Fetch property details
        fetch(`/api/properties/${propertyId}`)
          .then(res => res.json())
          .then(prop => {
            openPropertyDrawer({
              id: prop.id,
              name: prop.name || 'Unknown Property',
              type: prop.property_type || 'unknown',
              lat: prop.latitude,
              lng: prop.longitude,
              source: prop.source || 'unknown',
              asking_price: prop.asking_price,
            });
          });
      }
    }
  };

  useEffect(() => {
    if (mapRef.current) {
      mapRef.current.on('click', handleMapClick);
    }
    return () => {
      if (mapRef.current) {
        mapRef.current.off('click', handleMapClick);
      }
    };
  }, [mapRef]);

  return (
    <div className="app-container" style={{ height: '100vh', width: '100%' }}>
      <header className="app-header">
        <div className="header-left">
          <h1>Property Intelligence Engine</h1>
          <p>Multi-Source Real Estate Data Aggregation</p>
        </div>
        <div className="header-right">
          <button 
            onClick={forceSyncView} 
            className="force-sync-btn"
            title="Force Sync Current View"
          >
            🔄 Force Sync
          </button>
          <div className="search-box">
            <input 
              type="text" 
              placeholder="Search city, locality, or pincode..."
              onChange={(e) => searchZone(e.target.value)}
              disabled={zone.loading}
            />
            <button onClick={() => searchZone('Pune')} disabled={zone.loading} className="small-btn">
              Go
            </button>
          </div>
        </div>
      </header>
      
      <div className="main-layout">
        {/* Map Area */}
        <div className="map-area" ref={mapRef} onLoad={onMapLoad} />
        
        {/* Status Pill (rendered separately) */}
        <div className="status-pill">
          {zone.status === 'fetching' && (
            <div className="pill-content">
              <span>Loading Zone...</span>
              <span>{zone.record_count} records synced</span>
            </div>
          )}
          {zone.status === 'complete' && (
            <div className="pill-content">
              <span>Zone Loaded</span>
              <span>{zone.record_count}+ properties</span>
            </div>
          )}
          {zone.status === 'error' && (
            <div className="pill-content error">
              <span>Load Error</span>
            </div>
          )}
          {zone.status === 'cached' && (
            <div className="pill-content cached">
              <span>From Cache</span>
            </div>
          )}
        </div>
        
        {/* Property Drawer */}
        {showDrawer && selectedProperty && (
          <div className="property-drawer">
            <div className="drawer-header">
              <h3>{selectedProperty.name}</h3>
              <button onClick={closeDrawer}>&times;</button>
            </div>
            <div className="drawer-content">
              <div className="specs-grid">
                <div className="spec-card">
                  <h4>Overview</h4>
                  <p><strong>Type:</strong> {selectedProperty.type}</p>
                  <p><strong>Location:</strong> {selectedProperty.lat.toFixed(4)}, {selectedProperty.lng.toFixed(4)}</p>
                  <p><strong>Source:</strong> {selectedProperty.source}</p>
                  <p><strong>Asking Price:</strong> {selectedProperty.asking_price ? `$${selectedProperty.asking_price.toLocaleString()}` : 'N/A'}</p>
                </div>
                <div className="spec-card">
                  <h4>Connectivity</h4>
                  <p>Metro, Railway, Airport distances calculated</p>
                </div>
              </div>
              
              <div className="connectivity-section">
                <h4>A-to-Z Connectivity</h4>
                <p>
                  Metro: <span id="meta-distance">calculating...</span> km<br />
                  Railway: <span id="railway-distance">calculating...</span> km<br />
                  Airport: <span id="airport-distance">calculating...</span> km<br />
                  Hospital: <span id="hospital-distance">calculating...</span> km<br />
                  School: <span id="school-distance">calculating...</span> km<br />
                  IT Park: <span id="it-park-distance">calculating...</span> km<br />
                  Mall: <span id="mall-distance">calculating...</span> km
                </p>
              </div>
              
              <div className="raw-data-section">
                <h4>Raw Data & Source Verification</h4>
                <div className="source-links">
                  <a href="#" target="_blank" rel="noopener">OpenStreetMap Source</a>
                  <a href="#" target="_blank" rel="noopener">RERA Verification</a>
                  <a href="#" target="_blank" rel="noopener">MagicBricks Listing</a>
                  <a href="#" target="_blank" rel="noopener">IGR Valuation</a>
                </div>
                <button 
                  onClick={() => {
                    // Open raw JSON inspector
                    window.open(`/api/properties/${selectedProperty.id}`, '_blank');
                  }}
                  className="inspect-btn">
                  Inspect Raw JSON
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;

/* src/Map.css - Map styling */
.app-container {
  margin: 0;
  padding: 0;
  height: 100vh;
  width: 100%;
  overflow: hidden;
  font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
}

.app-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 20px;
  background: white;
  border-bottom: 1px solid #e0e0e0;
  box-shadow: 0 2px 4px rgba(0,0,0,0.1);
  position: sticky;
  top: 0;
  z-index: 100;
}

.header-left h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: #333;
}

.header-left p {
  margin: 4px 0 0 0;
  font-size: 13px;
  color: #666;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.force-sync-btn {
  background: #1890ff;
  color: white;
  border: none;
  padding: 8px 16px;
  border-radius: 4px;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.2s;
}

.force-sync-btn:hover {
  background: #055ace;
}

.search-box {
  display: flex;
  align-items: center;
  background: #f5f5f5;
  padding: 8px 16px;
  border-radius: 20px;
  border: 1px solid #ddd;
}

.search-box input {
  border: none;
  background: transparent;
  padding: 0 8px;
  font-size: 13px;
  outline: none;
}

.search-box .small-btn {
  background: #1890ff;
  color: white;
  border: none;
  padding: 0 12px;
  border-radius: 4px;
  font-size: 12px;
  cursor: pointer;
}

.main-layout {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 60px);
  overflow: hidden;
}

.map-area {
  flex: 1;
  width: 100%;
  min-height: 400px;
}

.status-pill {
  padding: 8px 20px;
  background: #f8f9fa;
  border-top: 1px solid #e0e0e0;
  border-bottom: 1px solid #e0e0e0;
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 12px;
  color: #666;
}

.pill-content {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pill-content span:first-child {
  font-weight: 500;
}

.pill-content.error {
  color: #ff4d4f;
  background: #fff0f0;
  padding: 4px 8px;
  border-radius: 4px;
}

.pill-content.cached {
  color: #52c41a;
}

.property-drawer {
  width: 320px;
  background: white;
  border-left: 1px solid #e0e0e0;
  height: calc(100vh - 60px);
  overflow-y: auto;
  position: fixed;
  right: 0;
  top: 60px;
  z-index: 50;
  box-shadow: -4px 0 12px rgba(0,0,0,0.15);
}

.drawer-header {
  padding: 16px 20px;
  border-bottom: 1px solid #e0e0e0;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.drawer-header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
  color: #333;
}

.drawer-header button {
  background: transparent;
  border: none;
  font-size: 20px;
  cursor: pointer;
  color: #999;
}

.drawer-content {
  padding: 20px;
}

.specs-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-bottom: 24px;
}

.spec-card {
  background: #fafafa;
  padding: 12px 16px;
  border-radius: 8px;
  border: 1px solid #eee;
}

.spec-card h4 {
  margin: 0 0 8px 0;
  font-size: 12px;
  font-weight: 500;
  color: #666;
}

.spec-card p {
  margin: 4px 0;
  font-size: 13px;
  color: #333;
}

.connectivity-section {
  background: #f5f5f5;
  padding: 16px;
  border-radius: 8px;
  margin-bottom: 24px;
}

.connectivity-section h4 {
  margin: 0 0 12px 0;
  font-size: 13px;
  font-weight: 500;
  color: #666;
}

.connectivity-section p {
  margin: 4px 0;
  font-size: 13px;
  color: #333;
}

.raw-data-section {
  background: #fafafa;
  padding: 16px;
  border-radius: 8px;
  border: 1px solid #eee;
}

.raw-data-section h4 {
  margin: 0 0 12px 0;
  font-size: 13px;
  font-weight: 500;
  color: #666;
}

.source-links {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.source-links a {
  color: #1890ff;
  text-decoration: underline;
  font-size: 12px;
  cursor: pointer;
}

.inspect-btn {
  width: 100%;
  margin-top: 12px;
  padding: 8px;
  background: #f5f5f5;
  border: 1px solid #ddd;
  border-radius: 4px;
  font-size: 13px;
  cursor: pointer;
  text-align: center;
}

.error-banner {
  background: #fff0f0;
  border: 1px solid #ff4d4f;
  color: #ff4d4f;
  padding: 8px 12px;
  border-radius: 4px;
  margin: 12px 0;
}