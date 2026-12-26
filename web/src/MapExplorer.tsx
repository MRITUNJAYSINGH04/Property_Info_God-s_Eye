// Interactive Map Explorer Component
// Property Intelligence Engine - Map Explorer View
// Features: layer toggles, click-through drawer, viewport-driven loading

import React, { useEffect, useRef, useState } from "react"
import MaplibreGl, { MaplibreEvent } from "maplibre-gl"
import "maplibre-gl/dist/maplibre-gl.css"
import Maplibregl from "maplibre-gl"

import { useMaplibreMap } from "react-maplibre-gl"

// Import data and spatial store
import type { PropertyData, City, DataCategory } from "../types/property"
import { initializeSpatialIndices, queryViewport, getCityData, getNearbyEntities } from "../lib/spatialStore"

// Import layer data (these would be imported from the generated TS files)
import * as PuneData from "../data/pune/buildings.ts" // Would be dynamic imports in production
import * as PuneAmenities from "../data/pune/amenities.ts"
import * as PuneTransit from "../data/pune/transit.ts"
import * as PuneValuationZones from "../data/pune/valuation_zones.ts"

import * as MumbaiData from "../data/mumbai/buildings.ts"
import * as MumbaiAmenities from "../data/mumbai/amenities.ts"
import * as MumbaiTransit from "../data/mumbai/transit.ts"
import * as MumbaiValuationZones from "../data/mumbai/valuation_zones.ts"

// Initialize spatial indices on component mount
// In a real app, this would import the actual data from the generated files

Maplibregl.accessToken = "maplibre-gl-accesstoken"

function MapExplorer() {
  const [city, setCity] = useState<City>("Pune")
  const [visibleLayer, setVisibleLayer] useState<DataCategory>("building")
  const [showDrawer, setShowDrawer] = useState(false)
  const [selectedProperty, setSelectedProperty] = useState<PropertyData | null>(null)
  const [viewportCount, setViewportCount] = useState({
    buildings: 0,
    amenities: 0,
    transit: 0,
    valuationZones: 0,
  })
  const [cityData, setCityData] = useState<PropertyData[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const mapRef = useRef<Maplibregl.Map | null>(null)

  // Initialize spatial indices when component mounts
  useEffect(() => {
    // In a real app, we'd import the actual data arrays from the generated TS files
    // For now, initialize with empty data and load on demand
    console.log(`Initializing spatial indices for ${city}...`)
    
    // Load default city data
    loadCityData(city)
    
    // Set up map event listeners when map is ready
    const loadMap = (map: Maplibregl.Map) => {
      mapRef.current = map
      
      // Add move end listener for viewport-driven loading
      map.on("moveend", handleMoveEnd)
      
      // Add zoom end listener
      map.on("zoomend", handleZoomEnd)
      
      // Add click listener
      map.on("click", handleMapClick)
    }
    
    return () => {
      mapRef.current?.off("moveend", handleMoveEnd)
      mapRef.current?.off("zoomend", handleZoomEnd)
      mapRef.current?.off("click", handleMapClick)
    }
  }, [city])

  // Load data for the selected city
  const loadCityData = async (cityName: City) => {
    setIsLoading(true)
    setCityData([])
    
    try {
      // In production, we'd import the actual data from the generated TS files
      // For now, simulate loading based on city
      const allData: PropertyData[] = []
      
      if (cityName === "Pune") {
        // @ts-ignore - importing generated data
        const puneBuildings = (PuneData as any).pune_buildings || []
        const puneAmenities = (PuneAmenities as any).pune_amenities || []
        const puneTransit = (PuneTransit as any).pune_transit || []
        const puneValuationZones = (PuneValuationZones as any).pune_valuation_zones || []
        
        allData.push(...puneBuildings, ...puneAmenities, ...puneTransit, ...puneValuationZones)
      } else {
        // @ts-ignore - importing generated data
        const mumbaiBuildings = (MumbaiData as any).mumbai_buildings || []
        const mumbaiAmenities = (MumbaiAmenities as any).mumbai_amenities || []
        const mumbaiTransit = (MumbaiTransit as any).mumbai_transit || []
        const mumbaiValuationZones = (MumbaiValuationZones as any).mumbai_valuation_zones || []
        
        allData.push(...mumbaiBuildings, ...mumbaiAmenities, ...mumbaiTransit, ...mumbaiValuationZones)
      }
      
      setCityData(allData)
      setIsLoading(false)
      
      // Initialize spatial indices after data loads
      initializeSpatialIndices(
        // @ts-ignore
        (PuneData as any).pune_buildings || [],
        // @ts-ignore
        (PuneAmenities as any).pune_amenities || [],
        // @ts-ignore
        (PuneTransit as any).pune_transit || [],
        // @ts-ignore
        (PuneValuationZones as any).pune_valuation_zones || [],
        // @ts-ignore
        (MumbaiData as any).mumbai_buildings || [],
        // @ts-ignore
        (MumbaiAmenities as any).mumbai_amenities || [],
        // @ts-ignore
        (MumbaiTransit as any).mumbai_transit || [],
        // @ts-ignore
        (MumbaiValuationZones as any).mumbai_valuation_zones || []
      )
    } catch (error) {
      console.error("Error loading city data:", error)
      setIsLoading(false)
    }
  }, [cityName])

  // Handle map move end - query viewport for entities
  const handleMoveEnd = (event: MaplibreEvent) => {
    if (mapRef.current && !isLoading) {
      const { center, zoom } = event.target.getCenterAndZoom()
      if (center && cityData.length > 0) {
        const [lat, lng] = center
        // Query viewport for all categories
        const categories: DataCategory[] = ["building", "amenity", "transit", "valuation_zone"]
        
        const promises = categories.map((cat) => 
          queryViewport(lat, lng, zoom, city as City).then((results) => {
            // In a real app, we'd filter by category and update state
            return results.length
          })
        )
        
        const results = await Promise.all(promises)
        setViewportCount({
          buildings: results[0] || 0,
          amenities: results[1] || 0,
          transit: results[2] || 0,
          valuationZones: results[3] || 0,
        })
      }
    }
  }

  // Handle zoom end - adjust clustering visibility
  const handleZoomEnd = (event: MaplibreEvent) => {
    if (mapRef.current) {
      const zoom = event.target.getZoom()
      // Update clustering based on zoom level
      // At high zoom: show individual pins, at low zoom: show clusters
      // This is handled automatically by Supercluster, but we can adjust UI indicators
      setIsLoading(false) // Reset loading state
    }

  // Handle map click - open property drawer
  const handleMapClick = (event: MaplibreEvent) => {
    if (!mapRef.current) return
    
    const features = mapRef.current.queryRenderedFeatures(event.point, {
      layers: ["building", "amenity", "transit", "valuation-zone"],
    })
    
    if (features.length > 0) {
      const feature = features[0]
      const propertyId = feature.properties?.id
      
      if (propertyId) {
        // Find the full property data
        const property = cityData.find((p) => p.id === propertyId)
        if (property) {
          setSelectedProperty(property)
          setShowDrawer(true)
        }
      }
    }
  }

  // Open property drawer
  const openDrawer = (property: PropertyData) => {
    setSelectedProperty(property)
    setShowDrawer(true)
  }

  // Close drawer
  const closeDrawer = () => {
    setShowDrawer(false)
    setSelectedProperty(null)
  }

  // Layer toggle handler
  const handleLayerToggle = (category: DataCategory) => {
    setVisibleLayer(category)
    // Filter city data to show only the selected category
    const filtered = getCityData(city as City, category)
    setCityData(filtered)
  }

  // Quick jump presets
  const quickJumps = {
    Pune: [
      { name: "Koregaon Park", lat: 18.5204, lng: 73.8567 },
      { name: "Hinjewadi/IT Park", lat: 18.5796, lng: 73.6460 },
      { name: "Baner", lat: 18.5600, lng: 73.8200 },
      { name: "Kothrud", lat: 18.5300, lng: 73.8200 },
      { name: "Wakad", lat: 18.6800, lng: 73.8200 },
    ],
    Mumbai: [
      { name: "Bandra", lat: 19.0809, lng: 72.8273 },
      { name: "Andheri", lat: 19.1263, lng: 72.8542 },
      { name: "Powai", lat: 19.1263, lng: 72.8542 },
      { name: "BKC", lat: 19.0897, lng: 72.8352 },
      { name: "South Mumbai", lat: 18.9223, lng: 72.8323 },
    ],
  }

  const handleQuickJump = (jump: { name: string; lat: number; lng: number }) => {
    // Center the map on the quick jump location
    if (mapRef.current) {
      mapRef.current.setCenter([jump.lng, jump.lat])
      mapRef.current.setZoom(12)
    }
  }

  // Layer control UI
  const layers = [
    { key: "buildings", label: "Buildings", category: "building", enabled: true },
    { key: "amenities", label: "Amenities", category: "amenity", enabled: true },
    { key: "transit", label: "Transit", category: "transit", enabled: true },
    { key: "valuation", label: "Valuation Zones", category: "valuation_zone", enabled: true },
  ]

  // Drawer content
  if (!selectedProperty) {
    return null
  }

  return (
    <div className="map-explorer">
      {/* HUD with viewport counts and quick jumps */}
      <header className="hud">
        <h2>Property Intelligence Engine</h2>
        <div className="hud-right">
          <span className="city-badge">{city}</span>
          <div className="viewport-counts">
            <div className="count-item">
              <span className="count-number">{viewportCount.buildings}</span>
              <span className="count-label">Buildings</span>
            </div>
            <div className="count-item">
              <span className="count-number">{viewportCount.amenities}</span>
              <span className="count-label">Amenities</span>
            </div>
            <div className="count-item">
              <span className="count-number">{viewportCount.transit}</span>
              <span className="count-label">Transit</span>
            </div>
            <div className="count-item">
              <span className="count-number">{viewportCount.valuationZones}</span>
              <span className="count-label">Valuation Zones</span>
            </div>
          </div>
        </div>
      </header>

      {/* Layer toggle controls */}
      <div className="layer-controls">
        {layers.map((layer) => (
          <div
            key={layer.key}
            className={`layer-toggle ${layer.enabled ? "enabled" : "disabled"} ${visibleLayer === layer.category ? "active" : ""}`}
            onClick={() => handleLayerToggle(layer.category)}
          >
            {layer.label}
          </div>
        ))}
      </div>

      {/* Map Container */}
      <div className="map-container" 
        ref={({ current: map }) => {
          // Map will be initialized by useMaplibreMap hook
        }}
        style={{ height: "calc(100vh - 80px)", width: "100%" }}
      />

      {/* Quick Jump Presets */}
      <div className="quick-jumps">
        <h3>Quick Jumps</h3>
        <div className="quick-jump-list">
          {city === "Pune" ? quickJumps.Pune : quickJumps.Mumbai.map((jump) => (
            <div
              key={jump.name}
              className="quick-jump-item"
              onClick={() => handleQuickJump(jump)}
            >
              {jump.name}
            </div>
          ))}
        </div>
      </div>

      {/* Property Drawer */}
      {showDrawer && selectedProperty && (
        <div className="property-drawer">
          <div className="drawer-header">
            <h3>{selectedProperty.title}</h3>
            <button onClick={closeDrawer}>&times;</button>
          </div>
          <div className="drawer-content">
            <div className="property-specs">
              <p><strong>Type:</strong> {selectedProperty.category}</p>
              <p><strong>City:</strong> {selectedProperty.city}</p>
              <p><strong>Location:</strong> {selectedProperty.lat.toFixed(4)}, {selectedProperty.lng.toFixed(4)}</p>
              <p><strong>Source:</strong> {selectedProperty.metadata?.source}</p>
              {selectedProperty.amenityType && (
                <p><strong>Amenity Type:</strong> {selectedProperty.amenityType}</p>
              )}
              {selectedProperty.buildingType && (
                <p><strong>Building Type:</strong> {selectedProperty.buildingType}</p>
              )}
              {selectedProperty.ratePerSqFt && (
                <p><strong>Rate (₹/sq ft):</strong> {selectedProperty.ratePerSqFt.toLocaleString()}</p>
              )}
              {selectedProperty.rentalYieldPercent && (
                <p><strong>Est. Rental Yield:</strong> {selectedProperty.rentalYieldPercent}%</p>
              )}
            </div>
            
            <div className="property-connectivity">
              <h4>Nearby Transit</h4>
              {selectedProperty.transitType && (
                <p>
                  <strong>{selectedProperty.transitType}:</strong> {selectedProperty.lineName || "N/A"}
                </p>
              )}
              <p>Distance to nearest transit: calculating...</p>
            </div>
            
            <div className="property-source">
              <h4>Data Source</h4>
              <p>{selectedProperty.metadata?.description || "OpenStreetMap"}</p>
              <p>Fetched: {selectedProperty.metadata?.fetchedAt ? 
                new Date(selectedProperty.metadata.fetchedAt).toLocaleDateString() : "N/A"}</p>
              <a 
                href="#" 
                target="_blank" 
                rel="noopener"
                className="inspect-link"
              >
                Inspect Raw Data
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default MapExplorer

// CSS styles would be in a separate file or styled-components