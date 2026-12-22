#### PR information

If you are asked to create a pull request on your operator's behalf, you **MUST** follow the template at
`.github/pull_request_template.md`. Do not disregard the template and generate your own description, the template
**MUST** be used for a PR to be valid.

#### Local builds on shorekeeper

Each unpacked build (`win-unpacked`, `linux-unpacked`) takes about 0.5 GB, and they filled the disk before. Once an
installer is built and verified, delete its unpacked folder in the same script, and keep only the installer. Builds made
in Docker belong to root, so delete theirs from inside a container as well. `pnpm dist:flatpak` still needs
`linux-unpacked`, so delete that one after the Flatpak is built.
