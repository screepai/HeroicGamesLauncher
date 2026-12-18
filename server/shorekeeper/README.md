# Shorekeeper Companion Daemon

Zero-dependency Node.js 22+ HTTP server that exposes your NAS visual novel library, synced metadata (VNDB matches, overrides, categories, playtime, reading log), cross-OS save snapshots, and captured screenshots to Heroic clients on Linux and Windows over LAN or Tailscale.

## Quick Start (Linux / systemd)

```bash
SHOREKEEPER_LIBRARY_DIR=/srv/nas/vns \
SHOREKEEPER_DATA_DIR=/var/lib/shorekeeper \
SHOREKEEPER_SMB_HINT=//shorekeeper/vns \
node server/shorekeeper/index.mjs
```

On first run, if `SHOREKEEPER_TOKEN` is not set, a random 48-character bearer token is generated and saved to `<SHOREKEEPER_DATA_DIR>/token.txt` (`chmod 600`). Paste this token into **Heroic → Settings → General → Visual novels → Shorekeeper Network Library**.

## Configuration

| Variable                        | Default         | Purpose                                                   |
| ------------------------------- | --------------- | --------------------------------------------------------- |
| `SHOREKEEPER_LIBRARY_DIR`       | `./vns`         | Folder with your visual novels (folders and archives)     |
| `SHOREKEEPER_DATA_DIR`          | `./data`        | Token, metadata, saves, screenshots and backups           |
| `SHOREKEEPER_PORT`              | `7842`          | Port                                                      |
| `SHOREKEEPER_BIND`              | `0.0.0.0`       | Address to listen on                                      |
| `SHOREKEEPER_TOKEN`             | generated       | Bearer token                                              |
| `SHOREKEEPER_HOSTNAME`          | system hostname | Name shown in Heroic                                      |
| `SHOREKEEPER_SMB_HINT`          | empty           | Share path suggested to clients for direct play           |
| `SHOREKEEPER_AUTO_EXTRACT`      | off             | `1` extracts uploaded archives when `?extract` is omitted |
| `SHOREKEEPER_ARCHIVE_PASSWORDS` | empty           | Passwords tried on archives extracted automatically       |

Without `SHOREKEEPER_TOKEN`, the generated token is also printed to the log on every start, so treat the log as private.

## Docker Compose

Edit the library volume path in `docker-compose.yml`. It is mounted read-only (`:ro`) by default, which is enough to install and play. Remove `:ro` to upload, extract, edit game files, or use "Free up space". Then run:

```bash
cd server/shorekeeper
docker compose up -d
docker compose logs shorekeeper
```

## Endpoints

| Endpoint                                                                       | Purpose                                                                                                              |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `GET /api/ping`                                                                | Unauthenticated liveness probe                                                                                       |
| `GET /api/health`                                                              | Server info, library count, SMB share hint                                                                           |
| `GET /api/catalog`                                                             | Scans `LIBRARY_DIR` (folders & archives)                                                                             |
| `GET /api/games/:id/manifest`                                                  | Lists files with sizes and timestamps                                                                                |
| `GET /api/games/:id/file?path=...`                                             | Streams game file with HTTP `Range` support                                                                          |
| `POST /api/games/:id/extract`                                                  | Extracts an archived VN directly on Shorekeeper (`password`, `deleteArchive`, zip-slip checks, single-folder unwrap) |
| `PUT /api/archives/:filename`                                                  | Streams a `.zip`/`.7z`/`.rar`/`.tar.gz`/`.tar.xz` upload directly to disk with optional `?extract=1&deleteArchive=1` |
| `GET /api/games/upload-manifest?folder=...`                                    | Returns existing files on Shorekeeper for incremental/resumable local-to-NAS folder sync                             |
| `PUT /api/games/upload-file?folder=...&path=...`                               | Streams an individual file from a local extracted VN folder onto Shorekeeper                                         |
| `POST /api/games/upload-finalize`                                              | Scans a freshly uploaded VN folder and returns its catalog metadata                                                  |
| `GET/POST /api/metadata`                                                       | Bidirectional metadata, VNDB, playtime & reading-log sync                                                            |
| `GET/PUT /api/saves/:appName`                                                  | Zipped save snapshot download/upload with SHA-256 conflict checks (`409`)                                            |
| `GET/POST /api/screenshots`                                                    | Cross-device screenshot gallery sync                                                                                 |
| `GET /api/saves/:appName/meta`                                                 | Hash, size, time and device of the current save                                                                      |
| `GET /api/backups`, `GET/PUT /api/backups/:name`                               | Library backup storage                                                                                               |
| `/api/games/:id/files...`                                                      | Browse and change a game's files, with undo history                                                                  |
| `/api/walkthroughs/:key`, `/api/walkthrough-progress/:key`, `/api/now-playing` | Shared walkthrough cache, ticked steps and the game being played                                                     |
| `GET /m`, `/api/phone/*`                                                       | Phone walkthrough page, using its own token                                                                          |
| `/api/tools/locale-emulator/*`                                                 | Shares Locale Emulator with Windows clients                                                                          |

> The included `Dockerfile` bundles `7zip`, `unzip`, and `tar`. Outside Docker, install them yourself for server-side extraction.

## Save history

When a save is replaced, the previous one is kept in `<SHOREKEEPER_DATA_DIR>/saves/history/<game>/`, up to 10 per game. There is no restore button yet: unzip the version you want into the game's save folder while the game is closed, then use **Sync saves now** on the game page. If Heroic reports a conflict, choose the local saves.
