"""All-India On-Demand Property & Geospatial Intelligence Backend (FastAPI v4.0)."""

import asyncio
import csv
import io
import os
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from pipeline.all_india_engine import (
    CITY_PRESETS,
    INDIA_LOCALITIES,
    enrich_entity_address,
    geocode_india,
    get_entity_details,
    prewarm_top_cities,
    query_viewport,
    stream_viewport,
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Skip background 12-city pre-warm on Vercel serverless cold starts
    task = None if os.environ.get("VERCEL") else asyncio.create_task(prewarm_top_cities())
    yield
    if task:
        task.cancel()


app = FastAPI(
    title="Property Info God's Eye — All-India SWR Geospatial Engine",
    version="4.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health():
    return {
        "status": "healthy",
        "version": "4.0.0",
        "cities": list(CITY_PRESETS.keys()),
        "localities_indexed": len(INDIA_LOCALITIES),
    }


@app.get("/api/cities")
async def get_cities():
    return {"cities": CITY_PRESETS, "localities": INDIA_LOCALITIES}


@app.get("/api/viewport")
async def viewport(
    west: float = Query(...),
    south: float = Query(...),
    east: float = Query(...),
    north: float = Query(...),
    zoom: float = Query(13.0),
    force: bool = Query(False),
):
    return await query_viewport(west, south, east, north, zoom=zoom, force=force)


@app.get("/api/viewport/stream")
async def viewport_stream(
    west: float = Query(...),
    south: float = Query(...),
    east: float = Query(...),
    north: float = Query(...),
    zoom: float = Query(13.0),
    force: bool = Query(False),
):
    return StreamingResponse(
        stream_viewport(west, south, east, north, zoom=zoom, force=force),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/reverse")
async def reverse_geocode(lat: float = Query(...), lng: float = Query(...)):
    return await enrich_entity_address(lat, lng)


@app.get("/api/entity-details")
async def entity_details(
    id: str = Query(...),
    lat: float = Query(...),
    lng: float = Query(...),
    name: str = Query("Property"),
    city: str = Query(""),
    state: str = Query(""),
    zone: str = Query(""),
):
    return await get_entity_details(id, lat, lng, name=name, city=city, state=state, zone=zone)


@app.get("/api/geocode")
async def geocode(q: str = Query("")):
    results = await geocode_india(q)
    return {"query": q, "results": results}


@app.get("/api/export")
async def export_viewport(
    west: float = Query(...),
    south: float = Query(...),
    east: float = Query(...),
    north: float = Query(...),
    zoom: float = Query(13.0),
    format: str = Query("csv"),
):
    data = await query_viewport(west, south, east, north, zoom=zoom, force=False)
    entities = data.get("entities", [])
    if format.lower() == "json":
        return JSONResponse(
            content=data,
            headers={"Content-Disposition": 'attachment; filename="visible_properties.json"'},
        )

    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "id", "name", "category", "subtype", "address", "pincode", "city", "zone", "state",
        "lat", "lng", "price_per_sqft", "circle_rate_sqft", "est_2bhk_price",
        "rent_2bhk_monthly", "rental_yield_pct", "rera_portal", "rera_reg_id",
        "elevation_m", "aqi", "flood_risk", "sources",
    ])
    for e in entities:
        p = e.get("pricing") or {}
        r = e.get("rera") or {}
        env = e.get("environment") or {}
        addr = e.get("address") or {}
        srcs = "; ".join(s.get("name", "") for s in e.get("sources") or [])
        writer.writerow([
            e.get("id"), e.get("name"), e.get("category"), e.get("subtype"),
            addr.get("full"), addr.get("pincode"),
            e.get("city"), e.get("zone"), e.get("state"),
            e.get("lat"), e.get("lng"),
            p.get("price_per_sqft"), p.get("circle_rate_sqft"), p.get("est_2bhk_price"),
            p.get("rent_2bhk_monthly"), p.get("rental_yield_pct"),
            r.get("portal"), r.get("reg_id"),
            env.get("elevation_m"), env.get("aqi"), env.get("flood_risk"),
            srcs,
        ])
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="visible_properties.csv"'},
    )


@app.post("/api/prewarm")
async def prewarm():
    summary = await prewarm_top_cities()
    return {"status": "ok", "prewarmed": summary}


if __name__ == "__main__":
    port = int(os.getenv("PORT", "8765"))
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
