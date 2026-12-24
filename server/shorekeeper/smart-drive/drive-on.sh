#!/bin/bash
# Sets up the drive for this user. Undo with drive-off.sh.
set -eu
cd "$(dirname "$0")"
umask 077
if fuser -sm ~/NasDrive 2>/dev/null; then
  echo "A program still uses the drive. Close the game first; nothing changed."
  exit 1
fi
mkdir -p ~/.config/nas-drive ~/.config/systemd/user ~/.config/heroic
if [ ! -s ~/.config/nas-drive/login.env ]; then
  pw=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf 'RCLONE_RC_USER=nas\nRCLONE_RC_PASS=%s\n' "$pw" > ~/.config/nas-drive/login.env
fi
. ~/.config/nas-drive/login.env
printf '%s:%s\n' "$RCLONE_RC_USER" "$RCLONE_RC_PASS" > ~/.config/heroic/smart-drive-login
install -m 644 nas-drive.service ~/.config/systemd/user/nas-drive.service
systemctl --user daemon-reload
systemctl --user enable nas-drive.service
# Also applies new settings. Saves the drive still holds survive this.
systemctl --user restart nas-drive.service
systemctl --user is-active nas-drive.service
