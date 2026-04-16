# Cloudflare Worker — Tunnel Relay

## Project Mithra

Cloudflare Worker that proxies WebSocket connections to a backend xray server, providing censorship circumvention through shared CDN infrastructure.

### Features

- WebSocket proxying to xray backend
- Bale API response camouflage (non-WebSocket requests return realistic Bale-like JSON)
- Path-based routing with allowed paths whitelist
- Fake request IDs and nginx-style headers for DPI evasion
- Configurable via environment variables

### Deployment

Deploy via Cloudflare dashboard or wrangler CLI:

```bash
wrangler deploy
```

### Configuration

Update the `targetDomain` constant to point to your backend xray server. The backend should be accessible via `<IP>.traefik.me` for TLS SNI resolution to a raw IP.

### License

MIT
