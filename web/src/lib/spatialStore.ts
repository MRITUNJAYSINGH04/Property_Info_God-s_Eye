// SuperCluster-based spatial index for Property Intelligence Engine
// Handles viewport-driven loading of Pune and Mumbai data without any database

import Supercluster from "supercluster"
import type { PropertyData, City, SpatialIndexEntry } from "./types/property"

// Initialize Supercluster instances for each city
// These are initialized on app startup with all the property data

// Pune Supercluster
let puneCluster: Supercluster | null = null
let puneIndices: SpatialIndexEntry[] = []

// Mumbai Supercluster
let mumbaiCluster: Supercluster | null = null
let mumbaiIndices: SpatialIndexEntry[] = []

/**
 * Initialize the spatial clusters with property data for both cities.
 * This should be called on app startup after the data files have been imported.
 */
export function initializeSpatialIndices(
  puneBuildings: PropertyData[],
  puneAmenities: PropertyData[],
  puneTransit: PropertyData[],
  puneValuationZones: PropertyData[],
  mumbaiBuildings: PropertyData[],
  mumbaiAmenities: PropertyData[],
  mumbaiTransit: PropertyData[],
  mumbaiValuationZones: PropertyData[]
): void {
  // Build Pune indices
  puneIndices = []
  const puneData: PropertyData[] = []
  
  puneBuildings.forEach((b) => {
    puneIndices.push({
      id: b.id,
      city: "Pune",
      category: b.category,
      lat: b.lat,
      lng: b.lng,
      bbox: computeBBox(b.lat, b.lng),
      data: b,
    })
    puneData.push(b)
  })
  
  puneAmenities.forEach((a) => {
    puneIndices.push({
      id: a.id,
      city: "Pune",
      category: a.category,
      lat: a.lat,
      lng: a.lng,
      bbox: computeBBox(a.lat, a.lng),
      data: a,
    })
    puneData.push(a)
  })
  
  puneTransit.forEach((t) => {
    puneIndices.push({
      id: t.id,
      city: "Pune",
      category: t.category,
      lat: t.lat,
      lng: t.lng,
      bbox: computeBBox(t.lat, t.lng),
      data: t,
    })
    puneData.push(t)
  })
  
  puneValuationZones.forEach((z) => {
    puneIndices.push({
      id: z.id,
      city: "Pune",
      category: z.category,
      lat: z.lat,
      lng: z.lng,
      bbox: computeBBox(z.lat, z.lng),
      data: z,
    })
    puneData.push(z)
  })
  
  // Build Mumbai indices
  mumbaiIndices = []
  const mumbaiData: PropertyData[] = []
  
  mumbaiBuildings.forEach((b) => {
    mumbaiIndices.push({
      id: b.id,
      city: "Mumbai",
      category: b.category,
      lat: b.lat,
      lng: b.lng,
      bbox: computeBBox(b.lat, b.lng),
      data: b,
    })
    mumbaiData.push(b)
  })
  
  mumbaiAmenities.forEach((a) => {
    mumbaiIndices.push({
      id: a.id,
      city: "Mumbai",
      category: a.category,
      lat: a.lat,
      lng: a.lng,
      bbox: computeBBox(a.lat, a.lng),
      data: a,
    })
    mumbaiData.push(a)
  })
  
  mumbaiTransit.forEach((t) => {
    mumbaiIndices.push({
      id: t.id,
      city: "Mumbai",
      category: t.category,
      lat: t.lat,
      lng: t.lng,
      bbox: computeBBox(t.lat, t.lng),
      data: t,
    })
    mumbaiData.push(t)
  })
  
  mumbaiValuationZones.forEach((z) => {
    mumbaiIndices.push({
      id: z.id,
      city: "Mumbai",
      category: z.category,
      lat: z.lat,
      lng: z.lng,
      bbox: computeBBox(z.lat, z.lng),
      data: z,
    })
    mumbaiData.push(z)
  })
  
  // Initialize Supercluster instances
  // MaxZoom: 19 for detailed building-level, minZoom: 10 for city-level clustering
  puneCluster = new Supercluster({ maxZoom: 19, minZoom: 10 })
  puneCluster.load(puneData)
  
  mumbaiCluster = new Supercluster({ maxZoom: 19, minZoom: 10 })
  mumbaiCluster.load(mumbaiData)
  
  console.log(`Spatial indices initialized: Pune (${puneIndices.length} entities), Mumbai (${mumbaiIndices.length} entities)`)
}

/**
 * Compute bounding box for a point at the given zoom level.
 * Higher zoom = smaller bbox, lower zoom = larger bbox for clustering.
 * @param lat Latitude in degrees
 * @param lng Longitude in degrees
 * @param zoom Zoom level (default: 15 for detailed viewport)
 */
function computeBBox(lat: number, lng: number, zoom: number = 15): [number, number, number, number] {
  // At zoom level 15, 1 degree ≈ 1.4 meters
  // At zoom level 10, 1 degree ≈ 14 meters
  // At zoom level 15, tile size is 256 meters
  // At zoom level 13, tile size is 1024 meters
  
  const earthCircumference = 40075016.686 // meters
  const cosLat = Math.cos(lat * Math.PI / 180)
  
  // Degrees per pixel at given zoom
  const degPerPixel = 360 / Math.pow(2, zoom)
  
  // Size of viewport in degrees (visible area)
  const viewportDegrees = degPerPixel * 256 // 256px map width
  
  const halfWidth = viewportDegrees / 2
  const halfHeight = viewportDegrees / (2 * cosLat) // Adjust for latitude
  
  return [lng - halfWidth, lat - halfHeight, lng + halfWidth, lat + halfHeight]
}

/**
 * Query the spatial index for all entities within the current viewport.
 * @param lat Center latitude of viewport
 * @param lng Center longitude of viewport
 * @param zoom Current map zoom level
 * @param city "Pune" or "Mumbai"
 * @returns Array of matching PropertyData entities
 */
export function queryViewport(
  lat: number,
  lng: number,
  zoom: number,
  city: "Pune" | "Mumbai"
): PropertyData[] {
  const cluster = city === "Pune" ? puneCluster : mumbaiCluster
  const indices = city === "Pune" ? puneIndices : mumbaiIndices
  
  if (!cluster) {
    console.warn(`${city} cluster not initialized. Returning empty results.`)
    return []
  }
  
  // Compute viewport bounding box
  const [west, south, east, north] = computeBBox(lat, lng, zoom)
  
  // Query Supercluster - returns indices of matching points
  const matchingIndices = cluster.getInBounds([west, south, east, north])
  
  // Return the actual property data
  return matchingIndices
    .map((idx: number) => {
      const entry = indices.find((e) => e.id === String(idx))
      return entry ? entry.data : null
    })
    .filter((data): data is PropertyData => data !== null)
}

/**
 * Get all entities for a specific city, optionally filtered by category.
 * @param city "Pune" or "Mumbai"
 * @param category Optional category filter
 * @returns Array of PropertyData entities
 */
export function getCityData(
  city: "Pune" | "Mumbai",
  category?: DataCategory
): PropertyData[] {
  const indices = city === "Pune" ? puneIndices : mumbaiIndices
  let results = indices.map((entry) => entry.data)
  
  if (category) {
    results = results.filter((data) => data.category === category)
  }
  
  return results
}

/**
 * Get entities near a specific location (within a certain distance).
 * @param lat Latitude
 * @param lng Longitude
 * @param city "Pune" or "Mumbai"
 * @param maxDistanceMeters Maximum distance in meters (default: 1000)
 * @returns Array of nearby PropertyData entities
 */
export function getNearbyEntities(
  lat: number,
  lng: number,
  city: "Pune" | "Mumbai",
  maxDistanceMeters: number = 1000
): PropertyData[] {
  const indices = city === "Pune" ? puneIndices : mumbaiIndices
  const results: PropertyData[] = []
  
  const earthRadius = 6371000 // meters
  
  for (const entry of indices) {
    const lat2 = entry.data.lat
    const lng2 = entry.data.lng
    
    // Haversine formula
    const dLat = ((lat2 - lat) * Math.PI) / 180
    const dLng = ((lng2 - lng) * Math.PI) / 180
    const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
    const distance = earthRadius * c
    
    if (distance <= maxDistanceMeters) {
      results.push(entry.data)
    }
  }
  
  return results
}

// Export DataCategory type for use in other modules
import type { DataCategory } from "./types/property"

export type { DataCategory }
