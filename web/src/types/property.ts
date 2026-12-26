/**
 * Property Intelligence Engine - Type Definitions
 * 
 * Unified schema for all property, building, project, transit, and amenity data
 * for Pune and Mumbai. All data is stored as plain JSON objects in source files,
 * with no external database connection.
 */

export type City = 'Pune' | 'Mumbai'

export type DataCategory =
  | 'building'
  | 'project'
  | 'listing'
  | 'transit'
  | 'amenity'
  | 'valuation_zone'

export type PropertySource =
  | 'openstreetmap'
  | 'maharera'
  | 'magicbricks'
  | '99acres'
  | 'osm'
  | 'igrmaharashtra'
  | 'data-gov-in'
  | 'manual'

export interface BaseProperty {
  id: string
  city: City
  category: DataCategory
  title: string
  lat: number
  lng: number
  /** Optional GeoJSON polygon for footprints/wards/polygons */
  polygon?: number[][]
  /** Source attribution and fetch metadata */
  metadata: {
    source: PropertySource
    fetchedAt: string  // ISO 8601 timestamp
    /** Human-readable source URL or identifier */
    description?: string
  }
  /** Zoom level at which this item should first appear (optional clustering hint) */
  minZoom?: number
  /** Zoom level at which this item should be hidden (optional clustering hint) */
  maxZoom?: number
}

export interface Building extends BaseProperty {
  category: 'building'
  /** Building type: residential, commercial, hotel, industrial, etc. */
  buildingType?: 'residential' | 'commercial' | 'hotel' | 'industrial' | 'mixed-use'
  /** Number of floors/stories */
  floors?: number
  /** Height in meters (if known) */
  heightMeters?: number
  /** OSM tags as fallback source */
  osmTags?: Record<string, string>
}

export interface Project extends BaseProperty {
  category: 'project'
  /** RERA ID if registered */
  reraId?: string
  /** Promoter/builder name */
  promoter?: string
  /** Status: registered, under-construction, completed, delayed */
  status?: 'registered' | 'under-construction' | 'completed' | 'delayed'
  /** Total units/floors */
  totalUnits?: number
  /** Total floors in the building */
  totalFloors?: number
  /** Approved completion date (YYYY-MM-DD) */
  completionDate?: string
  /** Registration date (YYYY-MM-DD) */
  registrationDate?: string
  /** Carpet area in sq ft */
  carpetAreaSqFt?: number
  /** Built-up area in sq ft */
  builtUpAreaSqFt?: number
}

export interface Listing extends BaseProperty {
  category: 'listing'
  /** Asking price in INR */
  askingPriceINR?: number
  /** Price per sq ft */
  pricePerSqFt?: number
  /** Monthly rent in INR */
  monthlyRentINR?: number
  /** BHK configuration (e.g., "2 BHK", "3 BHK") */
  bhkConfig?: string
  /** Carpet area in sq ft */
  carpetSqFt?: number
  /** Built-up area in sq ft */
  builtUpSqFt?: number
  /** Floor number (1-based) */
  floorNumber?: number
  /** Total floors in building */
  totalFloors?: number
  /** Furnishing status: unfurnished, semi-furnished, fully-furnished */
  furnishing?: 'unfurnished' | 'semi-furnished' | 'fully-furnished'
  /** Facing direction: North, South, East, West, North-East, etc. */
  facing?: string
  /** Age of property in years */
  ageYears?: number
}

export interface TransitNode extends BaseProperty {
  category: 'transit'
  /** Type of transit: metro, railway, bus, airport, highway */
  transitType: 'metro' | 'railway' | 'bus' | 'airport' | 'highway'
  /** Line/color name (e.g., 'Purple Line', 'Western Line', 'Blue Line') */
  lineName?: string
  /** Direction/frequency */
  direction?: string
  /** Distance to nearest station in meters */
  nearestStationDistanceMeters?: number
}

export interface Amenity extends BaseProperty {
  category: 'amenity'
  /** Type of amenity: school, hospital, park, mall, IT hub, etc. */
  amenityType: 'school' | 'hospital' | 'park' | 'mall' | 'it-park' | 'pharmacy' | 'police' | 'bank' | 'food'
  /** Name of the institution/facility */
  institution?: string
}

export interface ValuationZone extends BaseProperty {
  category: 'valuation_zone'
  /** Type: ready-reckoner zone, pincode zone, municipal ward */
  zoneType: 'ready-reckoner' | 'pincode' | 'municipal-ward' | 'census-tract'
  /** Rate per sq ft (INR) */
  ratePerSqFt?: number
  /** Range: min-max rate per sq ft */
  rateRange?: { min: number; max: number }
  /** Average rental yield percentage */
  rentalYieldPercent?: number
}

/** Union type for all property types */
export type PropertyData =
  | Building
  | Project
  | Listing
  | TransitNode
  | Amenity
  | ValuationZone

/**
 * Spatial index entry for Supercluster or grid-based querying.
 * Stores the bounding box for fast viewport queries.
 */
export interface SpatialIndexEntry {
  id: string
  city: City
  category: DataCategory
  lat: number
  lng: number
  /** Pre-computed bounding box [west, south, east, north] at current resolution */
  bbox: [number, number, number, number]
  /** Original property data */
  data: PropertyData
}