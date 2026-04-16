# Cloudflare Worker — Tunnel Relay

## Project Mithra

Cloudflare Worker that proxies WebSocket connections to a backend proxy server (Xray / SingBox), providing censorship circumvention through shared CDN infrastructure.

### Features

- WebSocket proxying to a Xray / SingBox backend
- Bale API response camouflage — non-WebSocket requests return realistic Bale-like JSON for active-probing resistance
- Path-based routing with an allowed-paths whitelist
- Bale protocol bridge mode: unwraps `X-Bale-Proto: 1` clients into raw tunnel bytes, wraps backend responses back into Bale protobuf envelopes
- Legacy passthrough mode for non-Bale clients
- Byte-compatible protobuf codec with [`bale-transport`](https://github.com/projectmithra/bale-transport) (Go) and its server-side unwrapper (Node)

### Architecture

```
Client (SingBox / V2RayNG / Hiddify)
  │ WSS with Bale-camouflaged protobuf (or legacy raw WS)
  ▼
Cloudflare Worker (this repo)      ← unwraps Bale protobuf, forwards raw tunnel bytes
  │ WSS to backend
  ▼
Backend WebSocket endpoint
(xray / sing-box / bale-unwrapper)
  │
  ▼
Open Internet
```

### Deployment

1. Install Wrangler:
   ```bash
   npm install -g wrangler
   ```

2. Edit `worker.js` — set `TARGET_DOMAIN` and (if needed) `BACKEND_PATH`:
   ```js
   const TARGET_DOMAIN = 'your-backend.example.com';
   const BACKEND_PATH  = '/api/v4/sync/data-stream';
   ```
   Using a wildcard-DNS service like `*.traefik.me` or `*.sslip.io` lets you set a TLS SNI that resolves to a raw IP without owning a domain.

3. Edit `wrangler.toml` — set your Worker `name`.

4. Deploy:
   ```bash
   wrangler deploy
   ```

### Configuration constants

| Constant            | Default                          | Purpose                                                    |
|---------------------|----------------------------------|------------------------------------------------------------|
| `TARGET_DOMAIN`     | `your-backend.example.com`       | Hostname of the backend WebSocket endpoint                 |
| `BACKEND_PATH`      | `/api/v4/sync/data-stream`       | Path on the backend that accepts the WebSocket upgrade     |
| `ALLOWED_PATHS`     | `[BACKEND_PATH, '/w']`           | Paths the Worker will accept; all others return camouflaged 404 |
| `MAX_PAYLOAD_SIZE`  | `4 MiB`                          | Hard cap on a single tunnel frame (matches `bale-transport`) |
| `PADDING_PREFIX`    | `4` bytes                        | Length-prefix width for the padding scheme (matches `bale-transport`) |

### What the Worker looks like from the outside

| Probe                                 | Response                                              |
|---------------------------------------|-------------------------------------------------------|
| `GET /`                               | 200 JSON `{ ok: true, result: { version, apiVersion, mkprotoVersion, serverTime } }` |
| `GET /api/v4/sync/data-stream` (no WS) | 426 JSON `{ ok: false, error: { code: 426, ... } }` + `Upgrade: websocket` header |
| `GET /w` (no WS)                      | 426 JSON — same shape as above                        |
| `GET /favicon.ico`                    | 204 No Content                                        |
| `GET /robots.txt`                     | 200 `User-agent: * / Disallow: /`                     |
| Anything else                         | 404 JSON                                              |

All responses include nginx / Bale-compatible headers: `Server: nginx/1.25.3`, `X-Request-Id`, `X-Content-Type-Options: nosniff`, HSTS, and cache-busting headers.

### License

MIT — Project Mithra
