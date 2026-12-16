# Shorekeeper Companion Daemon

Zero-dependency Node.js 22+ HTTP server that exposes your NAS visual novel library, synced metadata (VNDB matches, overrides, categories, playtime, reading log), cross-OS save snapshots, and captured screenshots to Heroic clients (e.g., Demiurge and Kagari) over LAN or Tailscale.

## Quick Start (Linux / systemd)

```bash
SHOREKEEPER_LIBRARY_DIR=/srv/nas/vns \
SHOREKEEPER_DATA_DIR=/var/lib/shorekeeper \
SHOREKEEPER_SMB_HINT=//shorekeeper/vns \
node server/shorekeeper/index.mjs
```

On first run, if `SHOREKEEPER_TOKEN` is not set, a random 48-character bearer token is generated and saved to `<SHOREKEEPER_DATA_DIR>/token.txt` (`chmod 600`). Paste this token into **Heroic → Settings → General → Visual novels → Shorekeeper Network Library**.

## Docker Compose

Edit the library volume path in `docker-compose.yml`, then run:

```bash
cd server/shorekeeper
docker compose up -d
docker compose logs shorekeeper
```

## Endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/ping` | Unauthenticated liveness probe |
| `GET /api/health` | Server info, library count, SMB share hint |
| `GET /api/catalog` | Scans `LIBRARY_DIR` (folders & archives) |
| `GET /api/games/:id/manifest` | Lists files with sizes and timestamps |
| `GET /api/games/:id/file?path=...` | Streams game file with HTTP `Range` support |
| `GET/POST /api/metadata` | Bidirectional metadata, VNDB, playtime & reading-log sync |
| `GET/PUT /api/saves/:appName` | Zipped save snapshot download/upload with SHA-256 conflict checks (`409`) |
| `GET/POST /api/screenshots` | Cross-device screenshot gallery sync |
