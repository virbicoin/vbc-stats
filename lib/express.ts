import express from 'express';
import { geoipHandler } from './routes/geoip.js';

const app = express();

// No CORS headers and no body parsers. The only browser that calls these routes is the dashboard,
// from its own origin, and no route reads a request body. Until 2026-12-08 `cors()` let any web
// page call /geoip from its visitors' browsers.
app.use(express.static('public'));

// GeoIP lookup endpoint (migrated from the former Next.js /api/geoip route).
// NOTE: it must NOT live under /api — Primus owns the '/api' pathname for node
// WebSocket connections and would hijack the HTTP request (426 Upgrade Required).
// Registered before the Vite/static SPA fallback in server.ts so it wins.
app.get('/geoip', geoipHandler);

export default app;
