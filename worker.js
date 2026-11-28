// Mithra Cloudflare Worker - Bale Protocol Bridge
//
// This Worker sits between the client and the origin server.
// It forwards all WebSocket traffic to the backend via passthrough.
// The server-side bale-unwrapper (bale-transport/server/unwrapper/)
// auto-detects Bale protobuf vs raw connections and handles stripping.
//
// The Worker provides active-probing resistance: non-WebSocket requests
// receive Bale-like JSON responses so the endpoint looks like a real
// Bale API server to scanners and censors.
//
// An optional in-Worker Bale mode (handleBaleProxy) is included but
// commented out in the routing logic — it offloads protobuf processing
// to the CF edge but requires backend WebSocket upgrade compatibility.
//
// Non-WebSocket requests get Bale-like JSON responses for active
// probing resistance.

// 
// CONFIGURATION
//
// Set TARGET_DOMAIN to your backend server using a wildcard DNS service.
// Cloudflare Workers cannot fetch() bare IP addresses — a hostname is
// required. Use one of these free wildcard DNS services:
//
//   nip.io:      1.2.3.4.nip.io      → resolves to 1.2.3.4
//   traefik.me:  1.2.3.4.traefik.me  → resolves to 1.2.3.4
//   sslip.io:    1.2.3.4.sslip.io    → resolves to 1.2.3.4
//
// The backend should run bale-unwrapper on port 80 with xray behind it.
// See: https://github.com/projectmithra/bale-transport/tree/main/server
// 

const TARGET_DOMAIN = '0.0.0.0.nip.io';  // ← Replace 0.0.0.0 with your server IP
const BACKEND_PATH = '/api/v4/sync/data-stream';

// Paths accepted on the Worker. Must include BACKEND_PATH and any
// Bale-mode path (conventionally `/w`).
const ALLOWED_PATHS = [BACKEND_PATH, '/ws/'];

// Hard cap on a single wrapped payload (4 MiB). Must match the Go/Node
// MaxPayloadSize in bale-transport. Oversize payloads are rejected rather
// than silently truncated.
const MAX_PAYLOAD_SIZE = 4 * 1024 * 1024;

// Length-prefix width for the padding scheme (4-byte uint32 big-endian).
// Must match bale-transport's `paddingLenPrefix`.
const PADDING_PREFIX = 4;

// 
// ENTRY POINT
// 

export default {
  async fetch(request /* , env, ctx */) {
    const url = new URL(request.url);

    // Preflight / probe: OPTIONS on any path.
    // Real Bale API endpoints respond to OPTIONS with a CORS preflight; a Worker
    // that 404s OPTIONS requests is a subtle fingerprint. Return a neutral
    // preflight response with the same nginx/Bale header set as the rest of
    // the camouflage responses.
    if (request.method === 'OPTIONS') {
      return handleOptions(request);
    }

    const upgradeHeader = request.headers.get('Upgrade');

    // Camouflage: Bale-like responses for non-WS requests
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
      return handleHTTP(url);
    }

    // Path whitelist
    if (!ALLOWED_PATHS.includes(url.pathname)) {
      return jsonResponse(404, { ok: false, error: { code: 404, message: 'Not Found' } });
    }

    // All WebSocket traffic is forwarded via legacy passthrough.
    // The server-side bale-unwrapper auto-detects Bale protobuf vs raw
    // connections and handles protocol stripping. This is more reliable
    // than in-Worker Bale mode (handleBaleProxy) which requires the
    // backend to accept minimal-header WebSocket upgrades.
    //
    // To re-enable in-Worker Bale processing (offloads protobuf work to
    // CF edge), uncomment the block below and ensure your backend accepts
    // WebSocket upgrades with only Upgrade/Connection/Host headers.
    //
    // const baleProto = request.headers.get('X-Bale-Proto');
    // if (baleProto === '1' && url.pathname === '/ws/') {
    //   return handleBaleProxy(request, url);
    // }
    return handleLegacyProxy(request, url);
  },
};

// 
// HTTP CAMOUFLAGE — Active-probing resistance
// 

function fakeRequestId() {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < buf.length; i++) {
    s += buf[i].toString(16).padStart(2, '0');
  }
  return s;
}

function baleHeaders(extra = {}) {
  return {
    'Server': 'nginx/1.25.3',
    'X-Request-Id': fakeRequestId(),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Pragma': 'no-cache',
    ...extra,
  };
}

function handleHTTP(url) {
  if (url.pathname === '/' || url.pathname === '') {
    return new Response('', {
      status: 401,
      headers: baleHeaders(),
    });
  }

  if (ALLOWED_PATHS.includes(url.pathname)) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: {
          code: 426,
          message: 'Upgrade Required',
          description: 'WebSocket connection expected',
        },
      }),
      {
        status: 426,
        headers: baleHeaders({
          'Content-Type': 'application/json; charset=utf-8',
          'Upgrade': 'websocket',
          'Connection': 'Upgrade',
        }),
      }
    );
  }

  if (url.pathname === '/favicon.ico') {
    return new Response(null, { status: 204, headers: baleHeaders() });
  }
  if (url.pathname === '/robots.txt') {
    return new Response('User-agent: *\nDisallow: /\n', {
      status: 200,
      headers: baleHeaders({ 'Content-Type': 'text/plain' }),
    });
  }

  return jsonResponse(404, { ok: false, error: { code: 404, message: 'Not Found' } });
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Server': 'nginx/1.25.3',
    },
  });
}

// OPTIONS preflight handler.
// Mirrors the CORS behaviour of a typical nginx-fronted API: advertises the
// usual verbs and echoes the client's requested headers back. Keeping the
// same Server header / header set as the rest of the camouflage so an
// active probe sees a consistent fingerprint.
function handleOptions(request) {
  const reqHeaders = request.headers.get('Access-Control-Request-Headers');
  const cors = {
    'Access-Control-Allow-Origin': request.headers.get('Origin') || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': reqHeaders || 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Allow-Credentials': 'true',
  };
  return new Response(null, {
    status: 204,
    headers: baleHeaders(cors),
  });
}

// 
// LEGACY PASSTHROUGH
// WebSocket upgrade is forwarded to the backend unchanged.
// 

async function handleLegacyProxy(request, url) {
  const backendURL = `http://${TARGET_DOMAIN}${BACKEND_PATH}${url.search}`;
  const newRequest = new Request(backendURL, {
    method: request.method,
    headers: request.headers,
    redirect: 'follow',
  });
  newRequest.headers.set('Host', TARGET_DOMAIN);

  try {
    return await fetch(newRequest);
  } catch (_e) {
    return jsonResponse(502, { ok: false, error: { code: 502, message: 'Bad Gateway' } });
  }
}

// 
// BALE PROTOCOL BRIDGE
// 

async function handleBaleProxy(request, url) {
  const pair = new WebSocketPair();
  const clientWs = pair[0];
  const serverWs = pair[1];
  serverWs.accept();

  // Connect to backend
  const backendURL = `http://${TARGET_DOMAIN}${BACKEND_PATH}${url.search}`;
  const backendRequest = new Request(backendURL, {
    headers: {
      'Upgrade': 'websocket',
      'Connection': 'Upgrade',
      'Host': TARGET_DOMAIN,
    },
  });

  let backendResponse;
  try {
    backendResponse = await fetch(backendRequest);
  } catch (_e) {
    serverWs.close(1011, 'Backend unreachable');
    return new Response(null, { status: 101, webSocket: clientWs });
  }

  const backendWs = backendResponse.webSocket;
  if (!backendWs) {
    serverWs.close(1011, 'Backend did not upgrade');
    return new Response(null, { status: 101, webSocket: clientWs });
  }
  backendWs.accept();

  let handshakeDone = false;
  let lastIndex = 0;
  let closed = false;

  const closeBoth = (code, reason) => {
    if (closed) return;
    closed = true;
    // Best-effort: emit a Bale terminate envelope so the client Read loop
    // sees a clean EOF before the WebSocket close frame arrives. Wrapped
    // in try/catch because serverWs may already be in a non-OPEN state
    // (e.g. if the client initiated the close).
    if (handshakeDone) {
      try { serverWs.send(encodeTerminateEnvelope()); } catch (_e) { /* ignore */ }
    }
    try { serverWs.close(code, reason); } catch (_e) { /* ignore */ }
    try { backendWs.close(code, reason); } catch (_e) { /* ignore */ }
  };

  // CLIENT -> WORKER: Bale protobuf -> unwrap -> raw to backend
  serverWs.addEventListener('message', (event) => {
    if (closed) return;
    try {
      const data = toUint8Array(event.data);
      const envelope = decodeClientEnvelope(data);

      switch (envelope.type) {
        case 'handshake': {
          serverWs.send(encodeHandshakeResponse());
          handshakeDone = true;
          break;
        }
        case 'request': {
          if (!handshakeDone) {
            closeBoth(1002, 'request before handshake');
            return;
          }
          const req = decodeRequest(envelope.request);
          lastIndex = req.index;
          if (req.payload) {
            const clean = stripPadding(req.payload);
            if (clean.length > MAX_PAYLOAD_SIZE) {
              closeBoth(1009, 'payload too large');
              return;
            }
            backendWs.send(clean);
          }
          break;
        }
        case 'ping': {
          const ping = decodePing(envelope.ping);
          serverWs.send(encodePong(ping.id));
          break;
        }
        default:
          // Unknown envelope type — ignore quietly
          break;
      }
    } catch (err) {
      console.error('Client frame error:', err && err.message ? err.message : err);
      closeBoth(1002, 'protocol error');
    }
  });

  // BACKEND -> WORKER: raw -> wrap in Bale protobuf -> client
  backendWs.addEventListener('message', (event) => {
    if (closed) return;
    try {
      const data = toUint8Array(event.data);
      if (data.length > MAX_PAYLOAD_SIZE) {
        closeBoth(1009, 'backend payload too large');
        return;
      }
      const padded = addPadding(data);
      const useResponse = lastIndex > 0 && Math.random() > 0.3;
      const wrapped = useResponse
        ? encodeResponseEnvelope(padded, lastIndex)
        : encodeUpdateEnvelope(padded);
      serverWs.send(wrapped);
    } catch (err) {
      console.error('Backend frame error:', err && err.message ? err.message : err);
      closeBoth(1011, 'encode error');
    }
  });

  serverWs.addEventListener('close', () => closeBoth(1000, 'client closed'));
  backendWs.addEventListener('close', () => closeBoth(1000, 'backend closed'));
  serverWs.addEventListener('error', () => closeBoth(1011, 'client error'));
  backendWs.addEventListener('error', () => closeBoth(1011, 'backend error'));

  return new Response(null, { status: 101, webSocket: clientWs });
}

// 
// HELPERS
// 

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  // Reject strings explicitly — tunnel traffic is always binary.
  // Silently TextEncoder-ing a string would corrupt real binary paths
  // whose bytes happen not to be valid UTF-8.
  throw new Error('Expected binary WebSocket frame, got ' + typeof data);
}

// 
// INLINE PROTOBUF CODEC
// Matches bale-transport/bale (Go) and server/unwrapper (Node) byte-for-byte.
// 

class PbWriter {
  constructor() {
    this.chunks = [];
    this.length = 0;
  }
  writeVarint(v) {
    if (!Number.isSafeInteger(v) || v < 0) {
      throw new Error('writeVarint: value out of range');
    }
    const buf = [];
    while (v > 0x7f) {
      buf.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    buf.push(v & 0x7f);
    const bytes = new Uint8Array(buf);
    this.chunks.push(bytes);
    this.length += bytes.length;
    return this;
  }
  writeTag(fn, wt) {
    return this.writeVarint((fn << 3) | wt);
  }
  writeBytes(fn, data) {
    if (typeof data === 'string') data = new TextEncoder().encode(data);
    if (!(data instanceof Uint8Array)) return this;
    this.writeTag(fn, 2);
    this.writeVarint(data.length);
    this.chunks.push(data);
    this.length += data.length;
    return this;
  }
  writeInt32(fn, v) {
    if (v !== 0) {
      this.writeTag(fn, 0);
      this.writeVarint(v);
    }
    return this;
  }
  finish() {
    const result = new Uint8Array(this.length);
    let offset = 0;
    for (const c of this.chunks) {
      result.set(c, offset);
      offset += c.length;
    }
    return result;
  }
}

class PbReader {
  constructor(buf) {
    this.buf = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
    this.pos = 0;
    this.len = this.buf.length;
  }
  // Varint decode uses arithmetic multiplication instead of bitwise shift
  // so values with shift >= 25 do not silently truncate under JS 32-bit
  // bitwise semantics. Correctly handles varints up to 2^53-1.
  readVarint() {
    let result = 0;
    let multiplier = 1;
    let bytes = 0;
    while (this.pos < this.len) {
      const b = this.buf[this.pos++];
      result += (b & 0x7f) * multiplier;
      bytes++;
      if ((b & 0x80) === 0) {
        if (!Number.isSafeInteger(result)) {
          throw new Error('Varint exceeds safe integer range');
        }
        return result;
      }
      if (bytes >= 5) {
        throw new Error('Varint too long');
      }
      multiplier *= 128;
    }
    throw new Error('Unexpected end of varint');
  }
  readTag() {
    const t = this.readVarint();
    return { fieldNumber: t >>> 3, wireType: t & 0x07 };
  }
  readBytes() {
    const len = this.readVarint();
    if (len < 0 || this.pos + len > this.len) {
      throw new Error('readBytes length out of range');
    }
    const bytes = this.buf.slice(this.pos, this.pos + len);
    this.pos += len;
    return bytes;
  }
  readString() {
    return new TextDecoder().decode(this.readBytes());
  }
  skip(wt) {
    switch (wt) {
      case 0:
        this.readVarint();
        break;
      case 1:
        this.pos += 8;
        break;
      case 2: {
        const l = this.readVarint();
        if (this.pos + l > this.len) throw new Error('skip length-delimited out of range');
        this.pos += l;
        break;
      }
      case 5:
        this.pos += 4;
        break;
      default:
        throw new Error(`Unknown wire type: ${wt}`);
    }
  }
  hasMore() {
    return this.pos < this.len;
  }
}

// 
// PADDING — protobuf-encoded length prefix, crypto-random padding bytes
// Format: [0x0A][varint(dataLen)][data][random_padding]
// Matches bale-transport/bale (Go) and server/unwrapper (Node).
// 

function addPadding(data) {
  const dataLen = data.length;
  if (dataLen > MAX_PAYLOAD_SIZE) {
    throw new Error(`payload exceeds MAX_PAYLOAD_SIZE (${dataLen} > ${MAX_PAYLOAD_SIZE})`);
  }

  let targetSize;
  if (dataLen < 50) targetSize = 50 + Math.floor(Math.random() * 150);
  else if (dataLen < 500) targetSize = Math.max(dataLen, 200) + Math.floor(Math.random() * 300);
  else if (dataLen < 4096) targetSize = dataLen + Math.floor(Math.random() * 512);
  else targetSize = dataLen + Math.floor(Math.random() * 64);
  if (targetSize < dataLen) targetSize = dataLen;

  // Encode length as protobuf tag+varint: [0x0A][varint(dataLen)]
  // Tag 0x0A = field 1, wire type 2 (length-delimited).
  const hdr = [0x0A];
  let v = dataLen;
  while (v > 0x7f) {
    hdr.push((v & 0x7f) | 0x80);
    v = v >>> 7;
  }
  hdr.push(v & 0x7f);
  const hdrLen = hdr.length;

  const paddingLen = targetSize - dataLen;
  const result = new Uint8Array(hdrLen + dataLen + paddingLen);

  // Write protobuf header
  for (let i = 0; i < hdrLen; i++) result[i] = hdr[i];
  result.set(data, hdrLen);

  // Fill padding with crypto-random bytes (traffic-analysis resistant)
  if (paddingLen > 0) {
    const paddingView = result.subarray(hdrLen + dataLen);
    crypto.getRandomValues(paddingView);
  }
  return result;
}

function stripPadding(data) {
  if (data.length < 2) return data;
  // New format: 0x0A (protobuf tag field 1, wire type 2) + varint length
  if (data[0] === 0x0A) {
    let pos = 1;
    let realLen = 0;
    let multiplier = 1;
    while (pos < data.length) {
      const b = data[pos++];
      realLen += (b & 0x7f) * multiplier;
      if ((b & 0x80) === 0) break;
      multiplier *= 128;
      if (pos > 6) return data; // varint too long
    }
    if (realLen + pos > data.length) return data;
    return data.slice(pos, pos + realLen);
  }
  // Legacy format: 4-byte uint32_be prefix
  if (data.length < PADDING_PREFIX) return data;
  const realLen =
    ((data[0] & 0xff) * 0x1000000) +
    ((data[1] & 0xff) << 16) +
    ((data[2] & 0xff) << 8) +
    (data[3] & 0xff);
  if (realLen < 0 || realLen + PADDING_PREFIX > data.length) return data;
  return data.slice(PADDING_PREFIX, PADDING_PREFIX + realLen);
}

// 
// PROTOBUF MESSAGE ENCODE / DECODE
// 

function decodeClientEnvelope(buffer) {
  const r = new PbReader(buffer);
  const result = { type: 'unknown' };
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag();
    switch (fieldNumber) {
      case 1:
        result.request = r.readBytes();
        result.type = 'request';
        break;
      case 2:
        result.ping = r.readBytes();
        result.type = 'ping';
        break;
      case 3:
        result.handshakeRequest = r.readBytes();
        result.type = 'handshake';
        break;
      default:
        r.skip(wireType);
    }
  }
  return result;
}

function decodeRequest(buffer) {
  const r = new PbReader(buffer);
  const result = { serviceName: '', method: '', payload: null, index: 0 };
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag();
    switch (fieldNumber) {
      case 1:
        result.serviceName = r.readString();
        break;
      case 2:
        result.method = r.readString();
        break;
      case 3:
        result.payload = r.readBytes();
        break;
      case 4:
        r.skip(wireType);
        break;
      case 5:
        result.index = r.readVarint();
        break;
      default:
        r.skip(wireType);
    }
  }
  return result;
}

function decodePing(buffer) {
  const r = new PbReader(buffer);
  let id = 0;
  while (r.hasMore()) {
    const { fieldNumber, wireType } = r.readTag();
    if (fieldNumber === 1) id = r.readVarint();
    else r.skip(wireType);
  }
  return { id };
}

function encodeHandshakeResponse() {
  const inner = new PbWriter();
  inner.writeInt32(1, 1);
  inner.writeInt32(2, 1);
  // serverTime as int64 varint (field 3, milliseconds)
  inner.writeTag(3, 0);
  inner.writeVarint(Date.now());
  const w = new PbWriter();
  w.writeBytes(5, inner.finish());
  return w.finish();
}

function encodePong(id) {
  const inner = new PbWriter();
  if (id !== 0) {
    inner.writeTag(1, 0);
    inner.writeVarint(id);
  }
  const w = new PbWriter();
  w.writeBytes(4, inner.finish());
  return w.finish();
}

function encodeResponseEnvelope(data, index) {
  const resp = new PbWriter();
  if (data && data.length > 0) resp.writeBytes(2, data);
  if (index) {
    resp.writeTag(3, 0);
    resp.writeVarint(index);
  }
  const w = new PbWriter();
  w.writeBytes(1, resp.finish());
  return w.finish();
}

function encodeUpdateEnvelope(data) {
  const upd = new PbWriter();
  if (data && data.length > 0) upd.writeBytes(1, data);
  const w = new PbWriter();
  w.writeBytes(2, upd.finish());
  return w.finish();
}

// Terminate envelope (ServerEnvelope field 3) — signals a clean EOF to the
// client BEFORE the WebSocket close frame. The Go client's Read loop treats
// this as io.EOF which unblocks any in-flight read promptly rather than
// waiting on the socket-level close to propagate.
function encodeTerminateEnvelope() {
  const w = new PbWriter();
  w.writeBytes(3, new Uint8Array(0));
  return w.finish();
}
