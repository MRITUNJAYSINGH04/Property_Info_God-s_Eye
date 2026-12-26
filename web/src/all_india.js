import Supercluster from 'supercluster';
import maplibregl from 'maplibre-gl';
import { apiUrl, fetchEntityDetailsFallback, fetchGeocodeFallback, fetchViewportFallback } from './lib/fallbackClient.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const CAT_COLORS = {
  building: '#ffd9a0',
  project: '#ff9f43',
  transit: '#54a0ff',
  amenity: '#2ed573',
};

const inr = (n) => {
  if (n == null || Number.isNaN(n)) return '—';
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(1)} L`;
  return `₹${Number(n).toLocaleString('en-IN')}`;
};

export function initAllIndiaEngine(map, { initialCity = 'gurgaon', onCityChange } = {}) {
  let clusterIndex = new Supercluster({ radius: 52, maxZoom: 12, minPoints: 2 });
  let currentEntities = [];
  let entityById = new Map();
  let debounceTimer = null;
  let activeEventSource = null;
  let hudCollapsed = false;
  let activePopup = null;
  let layerFilter = { building: true, project: true, transit: true, amenity: true };

  // ---------- Inject HUD, Return Pill, Lightbox & Drawer ----------
  const hud = document.createElement('div');
  hud.id = 'telemetry-hud';
  hud.className = 'telemetry-hud';
  hud.innerHTML = `
    <div class="hud-head">
      <div class="hud-title">
        <span class="hud-dot" id="hud-dot"></span>
        <span id="hud-loc">All-India Live Intelligence</span>
      </div>
      <div class="hud-actions">
        <button id="hud-refresh" class="hud-btn" title="Force refresh this area">↻ Refresh</button>
        <button id="hud-export-csv" class="hud-btn" title="Export visible area CSV">CSV</button>
        <button id="hud-export-json" class="hud-btn" title="Export visible area JSON">JSON</button>
        <button id="hud-toggle" class="hud-btn" title="Collapse/Expand">▾</button>
      </div>
    </div>
    <div class="hud-search-row">
      <input id="india-q" type="search" placeholder="Any Indian city, locality, or 6-digit PIN (e.g. Baner, 411045, Kochi)..." autocomplete="off" />
      <ol id="india-q-res" class="hud-q-res" hidden></ol>
    </div>
    <div class="hud-body" id="hud-body">
      <div class="hud-kpis" id="hud-kpis">
        <div><b>0</b><span>In View</span></div>
        <div><b>—</b><span>₹/sq.ft</span></div>
        <div><b>—</b><span>Circle Rate</span></div>
        <div><b>—</b><span>AQI / Elev</span></div>
      </div>
      <div class="hud-layers" id="hud-layers">
        <button data-cat="building" class="on">Buildings</button>
        <button data-cat="project" class="on">RERA</button>
        <button data-cat="transit" class="on">Transit</button>
        <button data-cat="amenity" class="on">Amenities</button>
      </div>
      <div class="hud-sources" id="hud-sources">
        <div class="hud-src-empty">Pan or zoom (z ≥ 9.5) to load live data...</div>
      </div>
      <div class="hud-live-strip" id="hud-live-strip"></div>
      <div class="hud-meta" id="hud-meta">Ready · Two-phase SWR tile cache</div>
    </div>
  `;
  document.body.appendChild(hud);

  const returnPill = document.createElement('button');
  returnPill.id = 'return-prop-pill';
  returnPill.className = 'return-prop-pill';
  returnPill.hidden = true;
  document.body.appendChild(returnPill);

  const lightbox = document.createElement('div');
  lightbox.id = 'photo-lightbox';
  lightbox.className = 'photo-lightbox';
  lightbox.hidden = true;
  lightbox.onclick = () => { lightbox.hidden = true; };
  document.body.appendChild(lightbox);

  const drawer = document.createElement('aside');
  drawer.id = 'intel-drawer';
  drawer.className = 'intel-drawer';
  drawer.hidden = true;
  document.body.appendChild(drawer);

  // ---------- Map Layers (Supercluster + Points + Route Highlight) ----------
  map.addSource('india-entities', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });

  map.addSource('route-highlight', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  });

  map.addLayer({
    id: 'route-line',
    type: 'line',
    source: 'route-highlight',
    filter: ['==', ['geometry-type'], 'LineString'],
    paint: {
      'line-color': '#ffd9a0',
      'line-width': 2.5,
      'line-dasharray': [2, 2],
      'line-opacity': 0.9,
    },
  });

  map.addLayer({
    id: 'route-pulse',
    type: 'circle',
    source: 'route-highlight',
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-color': '#54a0ff',
      'circle-radius': 11,
      'circle-opacity': 0.45,
      'circle-stroke-width': 2.5,
      'circle-stroke-color': '#ffffff',
    },
  });

  map.addLayer({
    id: 'india-clusters',
    type: 'circle',
    source: 'india-entities',
    filter: ['has', 'point_count'],
    paint: {
      'circle-color': ['step', ['get', 'point_count'], '#ff9f43', 20, '#ff6b6b', 60, '#54a0ff'],
      'circle-radius': ['step', ['get', 'point_count'], 16, 20, 22, 60, 28],
      'circle-opacity': 0.88,
      'circle-stroke-width': 2,
      'circle-stroke-color': '#ffffff',
    },
  });

  map.addLayer({
    id: 'india-cluster-count',
    type: 'symbol',
    source: 'india-entities',
    filter: ['has', 'point_count'],
    layout: {
      'text-field': '{point_count_abbreviated}',
      'text-font': ['Noto Sans Bold'],
      'text-size': 12,
    },
    paint: { 'text-color': '#0b0c10' },
  });

  map.addLayer({
    id: 'india-points',
    type: 'circle',
    source: 'india-entities',
    filter: ['!', ['has', 'point_count']],
    paint: {
      'circle-color': [
        'match', ['get', 'category'],
        'building', CAT_COLORS.building,
        'project', CAT_COLORS.project,
        'transit', CAT_COLORS.transit,
        'amenity', CAT_COLORS.amenity,
        '#ffd9a0',
      ],
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 4, 13, 6.5, 16, 9],
      'circle-stroke-width': 1.2,
      'circle-stroke-color': '#111217',
      'circle-opacity': 0.92,
    },
  });

  map.addLayer({
    id: 'india-labels',
    type: 'symbol',
    source: 'india-entities',
    minzoom: 13.8,
    filter: ['!', ['has', 'point_count']],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 11,
      'text-offset': [0, 1.3],
      'text-optional': true,
    },
    paint: {
      'text-color': '#f5f2eb',
      'text-halo-color': 'rgba(0,0,0,0.85)',
      'text-halo-width': 1.2,
    },
  });

  function renderClusters() {
    const src = map.getSource('india-entities');
    if (!src) return;
    const b = map.getBounds();
    const z = Math.floor(map.getZoom());
    if (z < 12) {
      const clusters = clusterIndex.getClusters(
        [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
        Math.max(0, Math.min(18, z))
      );
      src.setData({ type: 'FeatureCollection', features: clusters });
    } else {
      const filtered = currentEntities
        .filter((e) => layerFilter[e.category] !== false)
        .map((e) => ({
          type: 'Feature',
          properties: { id: e.id, name: e.name, category: e.category, subtype: e.subtype },
          geometry: { type: 'Point', coordinates: [e.lng, e.lat] },
        }));
      src.setData({ type: 'FeatureCollection', features: filtered });
    }
  }

  function highlightAndFly(fromEnt, targetLat, targetLng, targetId, label = '', distText = '') {
    const rSrc = map.getSource('route-highlight');
    if (rSrc) {
      const feats = [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [targetLng, targetLat] }, properties: {} },
      ];
      if (fromEnt) {
        feats.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: [[fromEnt.lng, fromEnt.lat], [targetLng, targetLat]] },
          properties: {},
        });
      }
      rSrc.setData({ type: 'FeatureCollection', features: feats });
    }

    if (activePopup) { activePopup.remove(); activePopup = null; }
    if (label) {
      activePopup = new maplibregl.Popup({ closeButton: true, offset: 14, className: 'pin-popup' })
        .setLngLat([targetLng, targetLat])
        .setHTML(`<div class="pp-title">${esc(label)}</div>${distText ? `<div class="pp-dist">${esc(distText)}</div>` : ''}`)
        .addTo(map);
    }

    if (fromEnt) {
      returnPill.textContent = `↩ Return to ${fromEnt.name}`;
      returnPill.hidden = false;
      returnPill.onclick = () => {
        returnPill.hidden = true;
        if (activePopup) { activePopup.remove(); activePopup = null; }
        map.flyTo({ center: [fromEnt.lng, fromEnt.lat], zoom: 15.6, duration: 900 });
      };
    }

    map.flyTo({ center: [targetLng, targetLat], zoom: Math.max(map.getZoom(), 15.2), duration: 1000 });
    if (targetId && entityById.has(targetId)) {
      setTimeout(() => openEntityDrawer(entityById.get(targetId)), 450);
    }
  }

  function applyViewportPayload(data, z) {
    currentEntities = data.entities || [];
    entityById = new Map(currentEntities.map((e) => [e.id, e]));

    const pts = currentEntities
      .filter((e) => layerFilter[e.category] !== false)
      .map((e) => ({
        type: 'Feature',
        properties: { id: e.id, name: e.name, category: e.category, subtype: e.subtype },
        geometry: { type: 'Point', coordinates: [e.lng, e.lat] },
      }));
    clusterIndex = new Supercluster({ radius: 52, maxZoom: 12, minPoints: 2 });
    clusterIndex.load(pts);
    renderClusters();
    updateHud(data, z);
  }

  function loadViewport(force = false) {
    const z = map.getZoom();
    const b = map.getBounds();
    const west = b.getWest().toFixed(5);
    const south = b.getSouth().toFixed(5);
    const east = b.getEast().toFixed(5);
    const north = b.getNorth().toFixed(5);

    if (z < 9.5 && !force) {
      document.getElementById('hud-meta').textContent = `Zoom z=${z.toFixed(1)} · Zoom in (z ≥ 9.5) or search any Indian city/PIN`;
      return;
    }

    if (activeEventSource) {
      activeEventSource.close();
      activeEventSource = null;
    }

    const dot = document.getElementById('hud-dot');
    dot.className = 'hud-dot fetching';
    document.getElementById('hud-meta').textContent = `SWR streaming (${west}, ${south}) @ z=${z.toFixed(1)}...`;

    const url = apiUrl(`/api/viewport/stream?west=${west}&south=${south}&east=${east}&north=${north}&zoom=${z.toFixed(1)}&force=${force}`);
    const es = new EventSource(url);
    activeEventSource = es;

    let receivedAny = false;
    es.onmessage = (ev) => {
      try {
        receivedAny = true;
        const data = JSON.parse(ev.data);
        applyViewportPayload(data, z);
        if (data.phase === 'live' || data.phase === 'cached') {
          dot.className = 'hud-dot live';
          es.close();
          if (activeEventSource === es) activeEventSource = null;
        }
      } catch (e) {
        console.error('SSE parse error', e);
      }
    };

    es.onerror = async () => {
      es.close();
      if (activeEventSource === es) activeEventSource = null;
      if (!receivedAny) {
        try {
          const fb = await fetchViewportFallback({ west, south, east, north, zoom: z });
          applyViewportPayload(fb, z);
        } catch { /* ignore */ }
      }
      dot.className = 'hud-dot live';
    };
  }

  function updateHud(data, z) {
    const loc = data.locality || {};
    const c = data.counts || {};
    document.getElementById('hud-loc').textContent = `${loc.zone || 'India'} · ${loc.city || ''}${loc.state ? ', ' + loc.state : ''}`;
    document.getElementById('hud-kpis').innerHTML = `
      <div><b>${(c.total || 0).toLocaleString()}</b><span>In View</span></div>
      <div><b>${loc.price_per_sqft ? '₹' + loc.price_per_sqft.toLocaleString('en-IN') : '—'}</b><span>Avg ₹/sq.ft</span></div>
      <div><b>${loc.circle_rate_sqft ? '₹' + loc.circle_rate_sqft.toLocaleString('en-IN') : '—'}</b><span>Circle Rate</span></div>
      <div><b>${loc.aqi ?? '—'} / ${loc.elevation_m != null ? loc.elevation_m + 'm' : '—'}</b><span>AQI / Elev</span></div>
    `;

    const srcs = data.sources || [];
    document.getElementById('hud-sources').innerHTML = srcs.map((s) => `
      <div class="hud-src-row">
        <span class="src-name">${esc(s.name)}</span>
        <span class="src-badge st-${esc(s.status.toLowerCase().replace(/[^a-z]/g, ''))}">${esc(s.status)}</span>
        <span class="src-stat">${s.count} · ${s.latency_ms}ms</span>
      </div>
    `).join('');

    const topEnts = (data.entities || []).slice(0, 4);
    const strip = document.getElementById('hud-live-strip');
    if (topEnts.length) {
      strip.innerHTML = topEnts.map((e) =>
        `<button class="hud-chip" data-eid="${esc(e.id)}" title="Fly to ${esc(e.name)}">${esc(e.name)}</button>`
      ).join('');
      strip.querySelectorAll('button').forEach((btn) => {
        btn.onclick = () => {
          const ent = entityById.get(btn.dataset.eid);
          if (ent) highlightAndFly(null, ent.lat, ent.lng, ent.id, ent.name);
        };
      });
    } else {
      strip.innerHTML = '';
    }

    const phaseLabel = data.phase === 'instant' ? 'Phase 1 Instant (revalidating live...)' : (data.cache_hits ? `Cached (${data.cache_hits}/${(data.tiles || []).length} tiles)` : 'Live Overpass + Open-Meteo');
    document.getElementById('hud-meta').textContent = `${phaseLabel} · ${data.total_latency_ms}ms · z=${z.toFixed(1)}`;
  }

  // ---------- Entity Click & Full A-to-Z Inspector Drawer ----------
  async function openEntityDrawer(ent) {
    const p = ent.pricing || {};
    const r = ent.rera || {};
    const env = ent.environment || {};
    const addr = ent.address || {};
    const ct = ent.contact || {};
    const sp = ent.specs || {};
    const near = (ent.connectivity || {}).nearest || {};
    const comp = (ent.connectivity || {}).competing || [];
    const srcs = ent.sources || [];
    const tags = ent.tags || {};

    const nearBtn = (label, item) => item
      ? `<button class="id-fly-row" data-lat="${item.lat}" data-lng="${item.lng}" data-id="${esc(item.id)}" data-label="${esc(item.name)}" data-dist="${item.distance_m}m away"><span>${label}</span><b>${esc(item.name)} (${item.distance_m}m) ⌖</b></button>`
      : `<div class="id-kv-row"><span>${label}</span><b>—</b></div>`;

    drawer.innerHTML = `
      <div id="id-photos" class="id-photos">
        <div class="id-photo-loading">Loading area & satellite photos...</div>
      </div>

      <div class="id-head">
        <div>
          <div class="id-kicker">${esc(ent.category.toUpperCase())} · ${esc(ent.subtype)} · ${esc(ent.city)}, ${esc(ent.state)}</div>
          <h2>${esc(ent.name)}</h2>
          <div class="id-sub">${esc(ent.zone)} · ${ent.lat.toFixed(5)}, ${ent.lng.toFixed(5)}</div>
        </div>
        <button id="id-close" class="iconbtn" aria-label="Close">×</button>
      </div>

      <div class="id-sec id-addr-box">
        <div class="id-sec-head">
          <h3>Full Street Address & Civic Hierarchy</h3>
          <button id="id-copy-addr" class="hud-btn">📋 Copy Address</button>
        </div>
        <p id="id-full-addr" class="id-addr-text">${esc(addr.full || `${ent.name}, ${ent.zone}, ${ent.city}, ${ent.state}`)}</p>
        <div class="id-kv" id="id-addr-kv">
          <div><span>Road / Street</span><b>${esc(addr.road || '—')}</b></div>
          <div><span>Sector / Locality</span><b>${esc(addr.locality || ent.zone)}</b></div>
          <div><span>City / State</span><b>${esc(addr.city || ent.city)}, ${esc(addr.state || ent.state)}</b></div>
          <div><span>PIN Code</span><b>${esc(addr.pincode || '—')}</b></div>
        </div>
      </div>

      <div class="id-grid">
        <div class="id-box">
          <div class="id-box-k">Market Price <span class="id-badge">${esc(p.badge || '~ Estimated')}</span></div>
          <div class="id-box-v">${p.price_per_sqft ? '₹' + p.price_per_sqft.toLocaleString('en-IN') + '/sq.ft' : '—'}</div>
          <div class="id-box-s">Est. 2BHK: ${inr(p.est_2bhk_price)} · Circle Rate: ₹${(p.circle_rate_sqft || 0).toLocaleString('en-IN')}</div>
        </div>
        <div class="id-box">
          <div class="id-box-k">Rental & Yield</div>
          <div class="id-box-v">${inr(p.rent_2bhk_monthly)}/mo</div>
          <div class="id-box-s">Yield: ${p.rental_yield_pct || '—'}% · Stamp Duty: ${r.stamp_duty_pct || '—'}%</div>
        </div>
      </div>

      <div class="id-sec">
        <div class="id-sec-head">
          <h3>Seller, Owner, Buyer & Contact Directory</h3>
          <button id="id-copy-contact" class="hud-btn">📋 Copy RERA & Contact</button>
        </div>
        <div class="id-kv">
          <div><span>Developer / Promoter</span><b>${esc(ct.developer || '—')}</b></div>
          <div><span>Contact Source</span><b><span class="id-badge">${esc(ct.role || 'Directory Lookup')}</span></b></div>
          <div><span>Phone</span><b>${ct.phone ? `<a href="tel:${esc(ct.phone)}">${esc(ct.phone)}</a>` : 'Not in public OSM tags'}</b></div>
          <div><span>Email</span><b>${ct.email ? `<a href="mailto:${esc(ct.email)}">${esc(ct.email)}</a>` : '—'}</b></div>
          <div><span>Website</span><b>${ct.website ? `<a href="${esc(ct.website)}" target="_blank" rel="noopener">Open Site ↗</a>` : '—'}</b></div>
        </div>
        <div id="id-buyer-intel" class="id-kv" style="margin-top:6px;"></div>
        <div class="id-actions-row" id="id-seller-links">
          <a class="hud-btn" href="${esc(ct.rera_search_url || r.portal_url)}" target="_blank" rel="noopener">🔍 Search Official IGR / RERA</a>
          <a class="hud-btn" href="${esc(ct.portal_search_url)}" target="_blank" rel="noopener">🏢 Live Seller Listings</a>
        </div>
      </div>

      <div class="id-sec">
        <h3>Parking & Flat-Buyer Checklist</h3>
        <div class="id-kv">
          <div><span>Configurations</span><b>${esc(sp.configs || '—')}</b></div>
          <div><span>Carpet / Super Area</span><b>${esc(sp.carpet_range_sqft || '—')} / ${esc(sp.super_area_range_sqft || '—')}</b></div>
          <div><span>Floors / Towers</span><b>${sp.floors ?? '—'} Floors · ${sp.towers ?? '—'} Towers</b></div>
          <div><span>Status / Facing</span><b>${esc(sp.status || '—')} · ${esc(sp.facing || '—')}</b></div>
          <div><span>Maintenance / Compliance</span><b>₹${sp.maintenance_sqft ?? '—'}/sq.ft · ${sp.rera_compliance_score ?? '—'}/100</b></div>
        </div>
        <div id="id-parking-checklist" class="id-kv" style="margin-top:6px;"></div>
      </div>

      ${r.reg_id ? `
        <div class="id-sec">
          <h3>State RERA & Regulatory (${esc(r.portal)})</h3>
          <div class="id-kv">
            <div><span>Registration ID</span><b>${esc(r.reg_id)}</b></div>
            <div><span>Status</span><b>${esc(r.status)}</b></div>
          </div>
        </div>
      ` : ''}

      <div class="id-sec">
        <h3>Airport, Railway & Transit Distance Matrix (Click to Fly)</h3>
        <div id="id-airport-rail" class="id-kv"></div>
        <div class="id-kv" style="margin-top:5px;">
          <div class="id-kv-row"><span>Metro Corridor</span><b>${esc((ent.connectivity || {}).metro_corridor || '—')}</b></div>
          ${nearBtn('Nearest Metro/Rail', near.metro)}
          ${nearBtn('Nearest Hospital', near.hospital)}
          ${nearBtn('Nearest School', near.school)}
          ${nearBtn('Nearest Park', near.park)}
        </div>
        ${comp.length ? `
          <div class="id-comp-title">Nearby Competing Properties</div>
          <div class="id-kv">
            ${comp.map((c) => `<button class="id-fly-row" data-lat="${c.lat}" data-lng="${c.lng}" data-id="${esc(c.id)}" data-label="${esc(c.name)}" data-dist="${c.distance_m}m away"><span>${esc(c.name)}</span><b>${c.distance_m}m ⌖</b></button>`).join('')}
          </div>
        ` : ''}
      </div>

      <div class="id-sec">
        <h3>Environment & Risk Telemetry</h3>
        <div class="id-kv">
          <div><span>Elevation</span><b>${env.elevation_m != null ? env.elevation_m + ' m' : '—'}</b></div>
          <div><span>Flood Risk</span><b>${esc(env.flood_risk || 'Low')}</b></div>
          <div><span>Live AQI / PM2.5</span><b>${env.aqi ?? '—'} / ${env.pm2_5 ?? '—'}</b></div>
        </div>
      </div>

      <div class="id-sec">
        <h3>Data Provenance & Upstream Sources</h3>
        <div class="id-sources">
          ${srcs.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener"><span>${esc(s.name)}</span><b>${esc(s.status)} ↗</b></a>`).join('')}
        </div>
        <details class="id-raw">
          <summary>All Raw Attributes (${Object.keys(tags).length} tags)</summary>
          <pre>${esc(JSON.stringify({ id: ent.id, tags, coordinates: [ent.lat, ent.lng], fetched_at: ent.fetched_at }, null, 2))}</pre>
        </details>
      </div>
    `;

    drawer.hidden = false;
    returnPill.hidden = true;

    const bindFlyButtons = (container) => {
      container.querySelectorAll('.id-fly-row').forEach((btn) => {
        btn.onclick = () => {
          highlightAndFly(
            ent,
            parseFloat(btn.dataset.lat),
            parseFloat(btn.dataset.lng),
            btn.dataset.id,
            btn.dataset.label || 'Destination',
            btn.dataset.dist || ''
          );
        };
      });
    };
    bindFlyButtons(drawer);

    document.getElementById('id-close').onclick = () => {
      drawer.hidden = true;
      returnPill.hidden = true;
      if (activePopup) { activePopup.remove(); activePopup = null; }
      const rSrc = map.getSource('route-highlight');
      if (rSrc) rSrc.setData({ type: 'FeatureCollection', features: [] });
    };

    document.getElementById('id-copy-addr').onclick = async () => {
      const txt = document.getElementById('id-full-addr').textContent;
      try {
        await navigator.clipboard.writeText(txt);
        document.getElementById('id-copy-addr').textContent = '✓ Copied';
        setTimeout(() => { const b = document.getElementById('id-copy-addr'); if (b) b.textContent = '📋 Copy Address'; }, 1500);
      } catch { /* ignore */ }
    };

    document.getElementById('id-copy-contact').onclick = async () => {
      const txt = `${ent.name} | Promoter: ${ct.developer || '—'} | RERA: ${r.reg_id || '—'} | Phone: ${ct.phone || 'N/A'} | Portal: ${r.portal_url || ''}`;
      try {
        await navigator.clipboard.writeText(txt);
        document.getElementById('id-copy-contact').textContent = '✓ Copied';
        setTimeout(() => { const b = document.getElementById('id-copy-contact'); if (b) b.textContent = '📋 Copy RERA & Contact'; }, 1500);
      } catch { /* ignore */ }
    };

    // Fetch rich entity details (photos, airport/rail matrix, parking, checklist, seller/buyer, address)
    try {
      const qs = new URLSearchParams({
        id: ent.id,
        lat: String(ent.lat),
        lng: String(ent.lng),
        name: ent.name,
        city: ent.city || '',
        state: ent.state || '',
        zone: ent.zone || '',
      });
      const detResp = await fetch(apiUrl(`/api/entity-details?${qs.toString()}`), { signal: AbortSignal.timeout(8000) });
      const det = detResp.ok ? await detResp.json() : await fetchEntityDetailsFallback({ lat: ent.lat, lng: ent.lng, name: ent.name });

      // 1. Photos
      const photoBox = document.getElementById('id-photos');
      if (photoBox && Array.isArray(det.photos) && det.photos.length) {
        photoBox.innerHTML = det.photos.map((ph) => `
          <div class="id-photo-card" data-full="${esc(ph.full_url || ph.url)}" data-cap="${esc(ph.caption)}">
            <img src="${esc(ph.url)}" alt="${esc(ph.caption)}" loading="lazy" />
            <span class="id-photo-src">${esc(ph.source)}</span>
          </div>
        `).join('');
        photoBox.querySelectorAll('.id-photo-card').forEach((card) => {
          card.onclick = () => {
            lightbox.innerHTML = `<div class="lb-inner"><img src="${esc(card.dataset.full)}" alt="" /><p>${esc(card.dataset.cap)}</p></div>`;
            lightbox.hidden = false;
          };
        });
      }

      // 2. Address enrichment
      if (det.address) {
        const a = det.address;
        const addrEl = document.getElementById('id-full-addr');
        const kvEl = document.getElementById('id-addr-kv');
        if (addrEl && a.full) addrEl.textContent = a.full;
        if (kvEl) {
          kvEl.innerHTML = `
            <div><span>Road / Street</span><b>${esc(a.road || '—')}</b></div>
            <div><span>Sector / Locality</span><b>${esc(a.locality || ent.zone)}</b></div>
            <div><span>City / State</span><b>${esc(a.city || ent.city)}, ${esc(a.state || ent.state)}</b></div>
            <div><span>PIN Code</span><b>${esc(a.pincode || '—')}</b></div>
          `;
        }
      }

      // 3. Seller & Buyer Market Profile
      const biEl = document.getElementById('id-buyer-intel');
      if (biEl && det.seller_buyer) {
        const sb = det.seller_buyer;
        biEl.innerHTML = `
          <div><span>Listing Channel</span><b>${esc(sb.listing_channel)}</b></div>
          <div><span>Active Buyer Profile</span><b>${esc(sb.buyer_profile)}</b></div>
          <div><span>Demand Ratio</span><b>${esc(sb.demand_ratio)}</b></div>
          <div><span>Negotiation Spread</span><b>${esc(sb.negotiation_spread)}</b></div>
          <div><span>IGR / Stamp Duty</span><b>${esc(sb.igr_index_note)}</b></div>
        `;
      }

      // 4. Parking & Checklist
      const pcEl = document.getElementById('id-parking-checklist');
      if (pcEl && det.parking && det.checklist) {
        const pk = det.parking, ck = det.checklist;
        pcEl.innerHTML = `
          <div><span>Covered Parking</span><b>${esc(pk.covered_slots)}</b></div>
          <div><span>Visitor / 2W Parking</span><b>${esc(pk.visitor_parking)}</b></div>
          <div><span>EV Charging</span><b>${esc(pk.ev_charging)}</b></div>
          <div><span>Water / Power Backup</span><b>${esc(ck.water_supply)} · ${esc(ck.power_backup)}</b></div>
          <div><span>Security & Lifts</span><b>${esc(ck.security)} · ${esc(ck.elevators)}</b></div>
          <div><span>Amenities</span><b>${esc(ck.clubhouse_amenities)}</b></div>
          <div><span>Property Tax (Est.)</span><b>${esc(ck.property_tax_est)}</b></div>
        `;
      }

      // 5. Airport & Railway Junction Matrix (clickable!)
      const arEl = document.getElementById('id-airport-rail');
      if (arEl && det.transit_matrix) {
        const ap = det.transit_matrix.airport;
        const rw = det.transit_matrix.railway;
        arEl.innerHTML = `
          <button class="id-fly-row" data-lat="${ap.lat}" data-lng="${ap.lng}" data-id="" data-label="${esc(ap.name)} (${esc(ap.iata)})" data-dist="${ap.straight_km} km straight · ~${ap.road_km} km road (${ap.drive_min} min)">
            <span>✈ Nearest Airport</span><b>${esc(ap.iata)} · ${ap.road_km} km (${ap.drive_min} min) ⌖</b>
          </button>
          <button class="id-fly-row" data-lat="${rw.lat}" data-lng="${rw.lng}" data-id="" data-label="${esc(rw.name)} (${esc(rw.code)})" data-dist="${rw.straight_km} km straight · ~${rw.road_km} km road (${rw.drive_min} min)">
            <span>🚆 Nearest Railway Jn</span><b>${esc(rw.code)} · ${rw.road_km} km (${rw.drive_min} min) ⌖</b>
          </button>
        `;
        bindFlyButtons(arEl);
      }
    } catch { /* ignore */ }
  }

  map.on('click', 'india-clusters', (e) => {
    const feat = e.features[0];
    const cid = feat.properties.cluster_id;
    const zoom = clusterIndex.getClusterExpansionZoom(cid);
    map.easeTo({ center: feat.geometry.coordinates, zoom: Math.min(16, zoom + 0.5) });
  });

  map.on('click', 'india-points', (e) => {
    const id = e.features[0].properties.id;
    const ent = entityById.get(id);
    if (ent) openEntityDrawer(ent);
  });

  for (const l of ['india-clusters', 'india-points']) {
    map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
  }

  const scheduleLoad = () => {
    clearTimeout(debounceTimer);
    renderClusters();
    debounceTimer = setTimeout(() => loadViewport(false), 320);
  };
  map.on('moveend', scheduleLoad);
  map.on('zoomend', scheduleLoad);

  document.getElementById('hud-refresh').onclick = () => loadViewport(true);
  document.getElementById('hud-toggle').onclick = () => {
    hudCollapsed = !hudCollapsed;
    document.getElementById('hud-body').hidden = hudCollapsed;
    document.getElementById('hud-toggle').textContent = hudCollapsed ? '▸' : '▾';
  };
  document.getElementById('hud-export-csv').onclick = () => {
    const b = map.getBounds();
    window.open(apiUrl(`/api/export?west=${b.getWest()}&south=${b.getSouth()}&east=${b.getEast()}&north=${b.getNorth()}&zoom=${map.getZoom()}&format=csv`), '_blank');
  };
  document.getElementById('hud-export-json').onclick = () => {
    const b = map.getBounds();
    window.open(apiUrl(`/api/export?west=${b.getWest()}&south=${b.getSouth()}&east=${b.getEast()}&north=${b.getNorth()}&zoom=${map.getZoom()}&format=json`), '_blank');
  };

  document.getElementById('hud-layers').querySelectorAll('button').forEach((btn) => {
    btn.onclick = () => {
      const cat = btn.dataset.cat;
      layerFilter[cat] = !layerFilter[cat];
      btn.classList.toggle('on', layerFilter[cat]);
      const pts = currentEntities
        .filter((e) => layerFilter[e.category] !== false)
        .map((e) => ({
          type: 'Feature',
          properties: { id: e.id, name: e.name, category: e.category, subtype: e.subtype },
          geometry: { type: 'Point', coordinates: [e.lng, e.lat] },
        }));
      clusterIndex = new Supercluster({ radius: 52, maxZoom: 12, minPoints: 2 });
      clusterIndex.load(pts);
      renderClusters();
    };
  });

  const qInput = document.getElementById('india-q');
  const qRes = document.getElementById('india-q-res');
  let qTimer = null;
  qInput.oninput = () => {
    clearTimeout(qTimer);
    const val = qInput.value.trim();
    if (!val) { qRes.hidden = true; return; }
    qTimer = setTimeout(async () => {
      try {
        const gRes = await fetch(apiUrl(`/api/geocode?q=${encodeURIComponent(val)}`), { signal: AbortSignal.timeout(5000) });
        const res = gRes.ok ? await gRes.json() : await fetchGeocodeFallback(val);
        const items = res.results || [];
        if (!items.length) { qRes.hidden = true; return; }
        qRes.innerHTML = items.map((it, idx) =>
          `<li data-idx="${idx}"><b>${esc(it.name)}</b><span>${esc(it.label)} · <i>${esc(it.source)}</i></span></li>`
        ).join('');
        qRes.hidden = false;
        qRes.querySelectorAll('li').forEach((li) => {
          li.onclick = () => {
            const it = items[+li.dataset.idx];
            qInput.value = it.label;
            qRes.hidden = true;
            map.flyTo({ center: [it.lng, it.lat], zoom: it.zoom || 13.8, duration: 1500 });
            if (onCityChange) onCityChange(it.name);
          };
        });
      } catch {
        qRes.hidden = true;
      }
    }, 200);
  };

  if (initialCity !== 'gurgaon') {
    setTimeout(() => loadViewport(false), 400);
  }

  return { loadViewport };
}
