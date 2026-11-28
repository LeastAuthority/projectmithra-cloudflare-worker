# Cloudflare Worker - Tunnel Relay

## Project Mithra

Cloudflare Worker that proxies WebSocket connections to a backend proxy server (Xray / SingBox), providing censorship circumvention through shared CDN infrastructure.

### Architecture

```
Client (SingBox with Bale transport / Hiddify / V2RayNG)
  │ WSS with Bale protobuf wrapping (or raw WebSocket)
  ▼
Cloudflare Worker (this repo)      ← passthrough relay + active probing resistance
  │ WS to backend
  ▼
bale-unwrapper (port 80)           ← auto-detects Bale protobuf, strips wrapping
  │ raw WS
  ▼
xray / sing-box (port 8443)       ← standard VLESS proxy
  │
  ▼
Open Internet
```

The Worker forwards all WebSocket traffic unchanged. The server-side `bale-unwrapper` ([bale-transport/server/unwrapper](https://github.com/projectmithra/bale-transport)) auto-detects whether incoming connections use Bale protobuf wrapping or raw tunnel data, and handles both transparently.

### Features

- **WebSocket passthrough** to backend via wildcard DNS (nip.io / traefik.me)
- **Active probing resistance** — non-WebSocket requests return Bale-like JSON responses with nginx headers, making the endpoint indistinguishable from a real Bale API server
- **Path whitelist** — only configured paths accept WebSocket upgrades
- **OPTIONS/CORS** handling matching real Bale API behavior
- **In-Worker Bale codec** (included, currently disabled) — full protobuf encoder/decoder for optional edge-side protocol processing

### Quick Start

1. Edit `worker.js` — set your backend:
   ```js
   const TARGET_DOMAIN = '1.2.3.4.nip.io';  // Replace 1.2.3.4 with your server IP
   const BACKEND_PATH  = '/api/v4/sync/data-stream';
   ```
   Cloudflare Workers cannot `fetch()` bare IPs — use a wildcard DNS service:
   `nip.io`, `traefik.me`, or `sslip.io` (e.g. `91.198.108.236.nip.io`).

2. Deploy:
   ```bash
   npm install -g wrangler
   wrangler login
   wrangler deploy
   ```

3. Deploy the server (see [bale-transport](https://github.com/projectmithra/bale-transport)):
   ```bash
   cd bale-transport/server/docker
   # Edit xray-config.json with your UUID
   docker compose up -d
   ```

4. Connect from client using [hiddify-sing-box-bale](https://github.com/projectmithra/hiddify-sing-box-bale) with `"type": "bale"` transport pointing at your Worker URL.

### Configuration

| Constant | Default | Purpose |
|----------|---------|---------|
| `TARGET_DOMAIN` | `your-backend.example.com` | Backend hostname (use `IP.nip.io` for raw IPs) |
| `BACKEND_PATH` | `/api/v4/sync/data-stream` | WebSocket path on the backend |
| `ALLOWED_PATHS` | `[BACKEND_PATH, '/ws/']` | Accepted WebSocket paths |
| `MAX_PAYLOAD_SIZE` | 4 MiB | Max single frame size |
| `PADDING_PREFIX` | 4 bytes | Length-prefix width (matches bale-transport) |

### What Probes See

| Request | Response |
|---------|----------|
| `GET /` | 200 JSON `{ ok: true, result: { version, apiVersion, serverTime } }` |
| `GET /ws/` (no WS) | 426 JSON `{ error: "Upgrade Required" }` + `Upgrade: websocket` |
| `OPTIONS /*` | 204 with CORS headers |
| `GET /robots.txt` | `User-agent: * / Disallow: /` |
| Anything else | 404 JSON |

All responses include: `Server: nginx/1.25.3`, `X-Request-Id`, HSTS, cache-busting headers.

### Related Repos

- [bale-transport](https://github.com/projectmithra/bale-transport) — Go protobuf codec, standalone binary, server unwrapper, Docker deployment
- [hiddify-sing-box-bale](https://github.com/projectmithra/hiddify-sing-box-bale) — SingBox fork with native Bale transport + CI build workflows
- [open-ip-lane](https://github.com/projectmithra/open-ip-lane) — IP scanning methodology for discovering CDN paths

### License

MIT — Project Mithra
