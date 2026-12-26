/* src/Dashboard.tsx - Master Operations Dashboard with Live Crawler Audit, Data Table & Sources Catalog */
import { useState, useEffect, useRef } from 'react';
import Maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

Maplibregl.accessToken = 'maplibre-gl-accesstoken';

interface PropertySummary {
  id: number;
  name: string;
  type: string;
  source: string;
  asking_price?: number;
  latitude: number;
  longitude: number;
}

interface CrawlJob {
  id: string;
  tile_id: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  started_at: string;
  completed_at?: string;
  records_added: number;
  source_count: number;
  city: string;
}

interface SourceCatalogEntry {
  source_name: string;
  category: string;
  endpoint: string;
  status: 'active' | 'rate-limited' | 'cached' | 'inactive';
  last_checked: string;
  connector_status: string;
}

function Dashboard() {
  const [view, setView] = useState<'map' | 'table' | 'crawler' | 'sources'>('map');
  const [mapRef] = useRef<Maplibregl.Map | null>(null);
  const [properties, setProperties] = useState<PropertySummary[]>([]);
  const [crawlJobs, setCrawlJobs] = useState<CrawlJob[]>([]);
  const [sourceCatalog, setSourceCatalog] = useState<SourceCatalogEntry[]>([]);
  const [selectedProperty, setSelectedProperty] = useState<PropertySummary | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [filter, setFilter] = useState({
    source: 'all' as string,
    category: 'all' as string,
    status: 'all' as string,
  });

  // Initialize map
  const onMapLoad = (map: Maplibregl.Map) => {
    if (mapRef.current) return;
    mapRef.current = map;
    
    // Set up initial view for Pune
    map.setCenter([73.95, 18.55]);
    map.setZoom(11);
    
    // Load initial zone data
    loadInitialZone();
  };

  // Load initial zone data
  const loadInitialZone = async () => {
    setIsLoading(true);
    try {
      const response = await fetch('/api/zones/load', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bbox: { south: 18.5, west: 73.8, north: 18.7, east: 74.0 },
          zoom: 11,
          force: true,
        }),
      });
      
      if (response.ok) {
        const data = await response.json();
        setProperties(data.properties || []);
        setIsLoading(false);
      }
    } catch (error) {
      console.error('Error loading initial zone:', error);
      setIsLoading(false);
    }
  };

  // Fetch crawl jobs
  const fetchCrawlJobs = async () => {
    try {
      const response = await fetch('/api/zones/stream');
      if (response.ok) {
        const data = await response.json();
        setCrawlJobs(data.jobs || []);
      }
    } catch (error) {
      console.error('Error fetching crawl jobs:', error);
    }
  };

  // Fetch source catalog
  const fetchSourceCatalog = async () => {
    try {
      const response = await fetch('/api/source-catalog');
      if (response.ok) {
        const data = await response.json();
        setSourceCatalog(data.sources || []);
      }
    } catch (error) {
      console.error('Error fetching source catalog:', error);
    }
  };

  // Refresh crawl jobs
  const refreshJobs = () => {
    fetchCrawlJobs();
    // Refresh every 3 seconds
    const timer = setTimeout(refreshJobs, 3000);
    return () => clearTimeout(timer);
  };

  // Refresh source catalog
  const refreshSources = () => {
    fetchSourceCatalog();
    // Refresh every 30 seconds
    const timer = setTimeout(refreshSources, 30000);
    return () => clearTimeout(timer);
  };

  // Open property drawer
  const openPropertyDrawer = (prop: PropertySummary) => {
    setSelectedProperty(prop);
  };

  // Close property drawer
  const closeDrawer = () => {
    setSelectedProperty(null);
  };

  // Export data
  const exportData = async (format: 'csv' | 'json' | 'xlsx') => {
    setIsLoading(true);
    try {
      let endpoint: string;
      switch (format) {
        case 'csv':
          endpoint = '/api/export.csv';
          break;
        case 'json':
          endpoint = '/api/export.json';
          break;
        case 'xlsx':
          endpoint = '/api/export.xlsx';
          break;
      }
      
      const response = await fetch(endpoint);
      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `properties_${new Date().toISOString().split('T')[0]}.${format}`;
        a.click();
        window.URL.revokeObjectURL(url);
      }
    } catch (error) {
      console.error('Error exporting data:', error);
    } finally {
      setIsLoading(false);
    }
  };

  // Delete a crawl job (simulated)
  const deleteJob = (jobId: string) => {
    // In production, would call API to remove job
    setCrawlJobs(crawlJobs.filter(job => job.id !== jobId));
  };

  // View handlers
  const handleViewChange = (newView: 'map' | 'table' | 'crawler' | 'sources') => {
    setView(newView);
    if (newView === 'map') {
      loadInitialZone();
    }
    if (newView === 'crawler') {
      fetchCrawlJobs();
    }
    if (newView === 'sources') {
      fetchSourceCatalog();
    }
  };

  // Key effect: fetch jobs and sources on mount
  useEffect(() => {
    const jobsTimer = refreshJobs();
    const sourcesTimer = refreshSources();
    return () => {
      clearTimeout(jobsTimer);
      clearTimeout(sourcesTimer);
    };
  }, []);

  return (
    <div className="dashboard-container" style={{ height: '100vh', width: '100%', overflow: 'hidden' }}>
      {/* Top Navigation */}
      <nav className="top-nav">
        <div className="nav-left">
          <h1>Property_Info_God_s_Eye</h1>
          <p>Master Real Estate &amp; Hospitality Intelligence Command Center</p>
        </div>
        <div className="nav-right">
          <button 
            onClick={() => handleViewChange('map')} 
            className={view === 'map' ? 'nav-tab active' : 'nav-tab'}
          >
            Map Explorer
          </button>
          <button 
            onClick={() => handleViewChange('table')} 
            className={view === 'table' ? 'nav-tab active' : 'nav-tab'}
          >
            Master Data Table
          </button>
          <button 
            onClick={() => handleViewChange('crawler')} 
            className={view === 'crawler' ? 'nav-tab active' : 'nav-tab'}
          >
            Live Crawler &amp; Update Audit
          </button>
          <button 
            onClick={() => handleViewChange('sources')} 
            className={view === 'sources' ? 'nav-tab active' : 'nav-tab'}
          >
            Top 200 Sources
          </button>
          <button 
            onClick={() => exportData('csv')} 
            className="export-btn"
            title="Export CSV"
            disabled={isLoading}
          >
            📊 Export
          </button>
        </div>
      </nav>

      {/* Main Content Area */}
      <div className="main-content" style={{ display: 'flex', height: 'calc(100vh - 80px)', width: '100%' }}>
        
        {/* Map View */}
        {view === 'map' && (
          <div className="map-view" style={{ flex: 1, width: '100%' }}>
            <div className="map-container" ref={onMapLoad} style={{ height: '100%', width: '100%' }} />
            <div className="map-toolbar">
              <button onClick={() => setView('table')} className="toolbar-btn">View Data Table</button>
              <button onClick={() => handleViewChange('crawler')} className="toolbar-btn">Crawler Audit</button>
              <button onClick={() => handleViewChange('sources')} className="toolbar-btn">Sources Catalog</button>
            </div>
          </div>
        )}

        {/* Master Data Table View */}
        {view === 'table' && (
          <div className="data-table-view" style={{ flex: 1, width: '100%', overflow: 'auto' }}>
            <div className="table-header">
              <h2>Master Property Data Table</h2>
              <div className="table-actions">
                <button onClick={() => exportData('csv')} className="export-btn-small">
                  📥 CSV
                </button>
                <button onClick={() => exportData('json')} className="export-btn-small">
                  📥 JSON
                </button>
                <span className="filter-badge">
                  Filter: {filter.source !== 'all' ? filter.source : 'All Sources'} | 
                  {filter.category !== 'all' ? filter.category : 'All Categories'}
                </span>
              </div>
            </div>
            
            {isLoading && (
              <div className="loading-spinner">
                <span>Loading properties...</span>
              </div>
            )}
            
            {!isLoading && properties.length === 0 && (
              <div className="empty-state">
                <p>No properties found. Use the Map Explorer to load zone data.</p>
                <button onClick={() => handleViewChange('map')} className="btn-primary">Load Map Data</button>
              </div>
            )}
            
            <table className="properties-table" width="100%">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Property Name</th>
                  <th>Type</th>
                  <th>Source</th>
                  <th>Price (₹)</th>
                  <th>Location</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {properties.map((prop, index) => (
                  <tr key={prop.id} onClick={() => openPropertyDrawer(prop)}>
                    <td>{index + 1}</td>
                    <td>{prop.name}</td>
                    <td>{prop.type}</td>
                    <td>{prop.source}</td>
                    <td>{prop.asking_price ? prop.asking_price.toLocaleString() : 'N/A'}</td>
                    <td>
                      {prop.latitude.toFixed(4)}, {prop.longitude.toFixed(4)}
                    </td>
                    <td>
                      <button
                        className="action-btn-small"
                        title="View Details"
                        onClick={(e) => {
                          e.stopPropagation();
                          openPropertyDrawer(prop);
                        }}
                      >
                        👁
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            
            {/* Pagination */}
            <div className="pagination">
              <span>
                Showing {Math.min(filter ? 50 : properties.length, 50)} of {properties.length} properties
              </span>
              <button onClick={() => /* prev page */} disabled>{'<'}</button>
              <button onClick={() => /* next page */} disabled>{'>'}</button>
            </div>
          </div>
        )}

        {/* Live Crawler & Update Audit View */}
        {view === 'crawler' && (
          <div className="crawler-audit-view" style={{ flex: 1, width: '100%', overflow: 'auto' }}>
            <div className="crawler-header">
              <h2>Live Crawler &amp; Update Audit</h2>
              <p>Real-time activity feed of every scrape job</p>
            </div>
            
            {isLoading && (
              <div className="loading-spinner">
                <span>Loading crawl jobs...</span>
              </div>
            )}
            
            {!isJobsAvailable && (
              <div className="empty-state">
                <p>No crawl jobs found. Click 'Force Sync' from the Map view to start.</p>
              </div>
            )}
            
            <div className="jobs-table">
              <table>
                <thead>
                  <tr>
                    <th>Job ID</th>
                    <th>City/Zone</th>
                    <th>Status</th>
                    <th>Records</th>
                    <th>Sources</th>
                    <th>Started</th>
                    <th>Completed</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {crawlJobs.map((job, idx) => (
                    <tr key={job.id} style={{ borderBottom: '1px solid #eee' }}>
                      <td>{job.id.substring(0, 8)}...</td>
                      <td>{job.city || 'Unknown'}</td>
                      <td>
                        <span className={getStatusBadgeClass(job.status)}>
                          {job.status}
                        </span>
                      </td>
                      <td>{job.records_added}</td>
                      <td>{job.source_count}</td>
                      <td>{job.started_at ? new Date(job.started_at).toLocaleString() : '—'}</td>
                      <td>{job.completed_at ? new Date(job.completed_at).toLocaleString() : '—'}</td>
                      <td>
                        <button 
                          onClick={() => /* inspect diff */} 
                          className="action-small"
                          title="Open Record"
                        >
                          👁
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            
            {crawlJobs.length === 0 && (
              <div className="empty-state">
                <p>No active crawl jobs. Use the Map Explorer to trigger zone loading.</p>
                <p>Or use Force Sync Current View to scrape the visible area.</p>
              </div>
            )}
          </div>
        )}

        {/* Top 200 Sources Catalog View */}
        {view === 'sources' && (
          <div className="sources-catalog-view" style={{ flex: 1, width: '100%', overflow: 'auto' }}>
            <div className="sources-header">
              <h2>Top 200 Property Data Sources &amp; APIs Catalog</h2>
              <p>Structured catalog of real estate, land registry, RERA, rental, PG, hospitality &amp; geospatial data sources</p>
            </div>
            
            {isLoading && (
              <div className="loading-spinner">
                <span>Loading source catalog...</span>
              </div>
            )}
            
            {!sourceCatalog.length && (
              <div className="empty-state">
                <p>No sources loaded. The catalog will populate as connectors are enabled.</p>
                <p>Click 'Test Source' to add a new connector.</p>
              </div>
            )}
            
            <div className="sources-table">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Source Name</th>
                    <th>Category</th>
                    <th>Data Provided</th>
                    <th>Cost/Access</th>
                    <th>Endpoint/URL</th>
                    <th>Connector Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sourceCatalog.map((source, idx) => (
                    <tr key={source.source_name} style={{ borderBottom: '1px solid #eee' }}>
                      <td>{idx + 1}</td>
                      <td>
                        <strong>{source.source_name}</strong>
                        <div className="source-desc">{source.category}</div>
                      </td>
                      <td>{source.category}</td>
                      <td>{/* Would show data provided */}</td>
                      <td>{/* Would show cost/access */}</td>
                      <td>
                        <div style={{ fontFamily: 'monospace', fontSize: '11px' }}>
                          {source.endpoint}
                        </div>
                      </td>
                      <td>
                        <span className={getConnectorStatusBadgeClass(source.connector_status)}>
                          {source.connector_status}
                        </span>
                      </td>
                      <td>
                        <button 
                          onClick={() => /* Test source */} 
                          className="action-small"
                          title="Test Source"
                        >
                          ✓
                        </button>
                        <button 
                          onClick={() => /* Add source */} 
                          className="action-small"
                          title="Add Source"
                        >
                          +
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            
            {/* Add Source Form */}
            <div className="add-source-form" style={{ margin: 20px 0, padding: 16px, background: #f5f5f5, borderRadius: 8 }}>
              <h3>Add New Source</h3>
              <div style={{ display: 'grid', gap: 12, gridTemplateColumns: '1fr 1fr' }}>
                <div>
                  <label>Source Name</label>
                  <input type="text" placeholder="e.g. MagicBricks" />
                </div>
                <div>
                  <label>Category</label>
                  <select>
                    <option>Buy/Rent Portals</option>
                    <option>RERA</option>
                    <option>Geospatial</option>
                    <option>Valuation</option>
                    <option>PG/Co-Living</option>
                    <option>Hotels</option>
                    <option>Government Records</option>
                  </select>
                </div>
                <div>
                  <label>Endpoint/URL</label>
                  <input type="text" placeholder="API endpoint or scrape URL" />
                </div>
                <div>
                  <label>Cost/Access</label>
                  <select>
                    <option>Free / Open API</option>
                    <option>Public Scrape</option>
                    <option>Paid API</option>
                  </select>
                </div>
              </div>
              <button 
                onClick={() => /* Handle add source */} 
                style={{ width: '100%', marginTop: 8, padding: 8 }}
                className="btn-primary"
              >
                Add Source
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// Helper functions
function getStatusBadgeClass(status: string): string {
  switch (status) {
    case 'completed': return 'badge-success';
    case 'running': return 'badge-running';
    case 'failed': return 'badge-error';
    case 'pending': return 'badge-pending';
    default: return 'badge-default';
  }
}

function getConnectorStatusBadgeClass(status: string): string {
  switch (status) {
    case 'active': return 'badge-success';
    case 'rate-limited': return 'badge-warning';
    case 'cached': return 'badge-info';
    case 'inactive': return 'badge-default';
    default: return 'badge-default';
  }
}

export default Dashboard;