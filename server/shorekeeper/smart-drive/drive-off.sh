#!/bin/bash
# Turns the drive off; games then use /mnt/vn. Refuses while saves are waiting.
set -eu
if fuser -sm ~/NasDrive; then
  echo "A program still uses the drive. Close the game first; nothing changed."
  exit 1
fi
. ~/.config/nas-drive/login.env
left=$(curl -sf -m 5 -K - -X POST http://127.0.0.1:5572/vfs/stats <<<"user = \"$RCLONE_RC_USER:$RCLONE_RC_PASS\"" |
  python3 -c 'import json,sys; d=json.load(sys.stdin)["diskCache"]; print(d["uploadsInProgress"]+d["uploadsQueued"])' || echo unknown)
if [ "$left" != 0 ] && [ "${1:-}" != --force ]; then
  echo "Saves still waiting to reach the NAS: $left. Nothing changed."
  echo "Open Heroic with the NAS connected and press Play on the game to settle them."
  echo "With --force the drive turns off anyway and keeps them until it is on again."
  exit 1
fi
systemctl --user disable --now nas-drive.service
echo "Drive is off."
