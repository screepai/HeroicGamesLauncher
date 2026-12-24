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

The token is never written to the log. Without `SHOREKEEPER_TOKEN`, the log only shows where `token.txt` is.

## Live library updates

Heroic subscribes to the authenticated `GET /api/catalog/events` stream.
Shorekeeper sends a `catalog` event on connect, on top-level library changes,
after server file operations and when the launcher list or metadata changes.
Clients fetch `GET /api/catalog?live=1` with the previous ETag and refresh
the open library. Pending local category edits wait for a full sync. Save
files and screenshots are never transferred by this stream. A `backups` event
follows each uploaded or deleted settings backup.

Allow long-lived HTTP responses through any reverse proxy and disable
response buffering for the event stream. When copying games directly, move
the finished folders into the library so the server sees a complete game.

## Pinning game launchers

To keep the catalog from guessing which executable to launch, create
`catalog-launchers.json` in the server data directory.
Use exact folder names and paths relative to each game folder.

```json
{
  "Example": [
    { "title": "Example JP", "executable": "game.exe" },
    { "title": "Example EN", "executable": "en/game.exe" }
  ],
  "Incomplete download": []
}
```

The first launcher keeps the folder's original catalog ID. Additional launchers
get separate IDs based on their paths for playtime and saves. Keep the first
entry in place once saves have synced. Editions still share the same files.
Set different save folders in Heroic when needed. Missing executables are
skipped. An empty list hides the folder without changing any files.

When renaming a game folder, set `idFromFolder` on its first launcher to the original folder name. Keep the pin under the new folder name and update the executable path. This preserves the primary catalog ID used by saves and metadata.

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
| `POST /api/archives/preflight`                                                 | Checks the extraction destination, upload space and requested RAR decoder before transfer.                           |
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

> The included `Dockerfile` bundles `7zip`, `unzip`, and `tar`. Outside Docker, install them yourself for server-side extraction. RAR5 requires a decoder. On Ubuntu, install `7zip-rar` alongside `7zip` or point `SHOREKEEPER_7Z_BIN` at a RAR-capable 7-Zip executable. Check for a decoder line such as `D 40305 Rar5` in `7z i`.

When a watched archive already lives at the root of the configured SMB share, Heroic requests extraction in place and leaves the original for explicit cleanup. Shorekeeper opens one additional layer if the contents consist of a single archive or one split set, optionally in a folder with accompanying TXT, NFO or GIF files. Games that include a launcher alongside archive assets keep those assets intact.

## Watcher and folder review

When the watched directory is the configured Shorekeeper SMB root, the server owns game discovery. Its catalog events also tell Heroic to check the directory for new archives. A 30-second fallback check covers missed notifications. With archive detection enabled, the watcher offers originals for extraction and the library shows their published game folders. A separate local directory keeps its own filesystem watcher.

Both individual uploads and batches use the same folder picker. Heroic requests one conditional catalog refresh after saving a batch. A manual catalog sync still rechecks paths on disk.

Heroic requests preflight with `reviewFolders: true` because the final folder name is still undecided. It posts the extraction options to `/api/games/:id/prepare-extraction`. Shorekeeper unpacks into a hidden directory and returns a review ID plus available folders, file counts and suggested executables. No game is published at this step.

Post `{ "relativePath": "wrapper/Game", "destinationName": "Game" }` to `/api/archives/reviews/:id` to publish only that subtree. An empty relative path keeps the entire tree. Existing destinations are rejected and can be renamed without unpacking again. Files outside the chosen folder are discarded from staging. Keep the original archive if those files are needed. Delete the review with HTTP DELETE to discard it, or let it expire after two hours. Unfinished reviews do not survive a daemon restart.

Shorekeeper checks the volume list and source identities before publication and cleanup. If the source changes, discard the pending selection and extract again. After a lost reply, repeat the same folder selection and name. The running daemon keeps the latest 256 successful results in memory and rejects a different selection for an already saved review.

## Upload and local removal

Deploy the server before updating clients. An upload to an existing game includes its catalog ID at finalization. The server returns the linked launcher, including IDs retained after folder migrations. A new upload without an ID uses the primary launcher. If the selection has disappeared, the client keeps its local files.

Before removing a local game, Heroic requests `GET /api/games/:id/manifest?verify=1`. Shorekeeper reads the files and returns SHA-256 digests. Normal manifest requests still use sizes and timestamps. Verification adds disk reads on both devices and transfers only the manifest. If the server cannot provide digests, or the copies differ, cleanup stops. Compare both copies before deciding which to keep.

Game files are checked again for changes after save sync. Detected save folders inside the install use the separate verified backup step. The client checks the game ID, install path and directory identity before deleting. Keep the app open until cleanup finishes.

## Archive checks

Before uploading for extraction, Heroic sends `filename`, `uploadBytes` and, for recognized RAR headers, `rarVersion` (4 or 5). NAS files already on the server use zero upload bytes. Preflight cannot predict expanded size or guarantee the archive is complete. Extraction still verifies the result in staging. A retry with identical bytes can reuse an existing archive. Different contents under the same name return a conflict. Archive publication uses a hard link in the library directory to avoid overwriting a concurrent upload.

The watcher waits for nonempty, consecutively numbered parts to settle. A pause before the final part arrives can still look complete. Unanswered archive prompts survive a restart. Cleanup checks the volume names and file identities against the versions seen before processing.

Run `pnpm test:shorekeeper` from the repository root before deploying. It runs the daemon tests and the client, watcher, archive dialog and library availability regressions against disposable fixtures.

## Save history

When a save is replaced, the previous one is kept in `<SHOREKEEPER_DATA_DIR>/saves/history/<game>/`, up to 10 per game. There is no restore button yet: unzip the version you want into the game's save folder while the game is closed, then use **Sync saves now** on the game page. If Heroic reports a conflict, choose the local saves.

## Smart NAS drive on Linux

`smart-drive/` runs an rclone mount of an SMB share already mounted at `/mnt/vn`. It answers file lookups from memory, so games that look for many missing files stall far less. It needs `rclone` and `fuse3`.

1. Copy the folder to the PC and run `./drive-on.sh`. It creates a random login for the drive's local control port and starts the `nas-drive` user service.
2. In Heroic's Shorekeeper settings, set the smart drive path to the `NasDrive` folder in your home folder.

`./drive-off.sh` turns it off, unless a game is using the drive or saves are still waiting to upload. Heroic then uses the share directly.

The drive never uploads a save by itself (`--vfs-write-back 87600h`). Heroic compares each held save with the NAS and releases it, usually within a few seconds of the game writing it. If the two differ in a way this PC did not cause, nothing is replaced and Heroic asks which version to use. Two things follow from that:

- Saves only reach the NAS while Heroic runs. An older Heroic does not release them at all, so set the write-back to `2s` before going back to one.
- Copy files to the library through the normal share, not through the drive. The drive would hold them.

While a PC may still have saves of a game, a note in `.heroic-saves` on the share names it, and other PCs warn before they start that game.

On Windows the Heroic installer applies the write-back setting to a drive that runs as the scheduled task `NasDrive`.
