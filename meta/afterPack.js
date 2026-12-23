// @ts-check
const { chmod, lstat, readdir } = require('node:fs/promises')
const { join } = require('node:path')

/**
 * Packages keep the modes of the build machine, which can leave the installed
 * program files writable by every user. Only root may change them.
 * @param {string} path
 */
async function restrictPermissions(path) {
  const stats = await lstat(path)
  if (stats.isSymbolicLink()) return
  const runnable = stats.isDirectory() || (stats.mode & 0o111) !== 0
  await chmod(path, runnable ? 0o755 : 0o644)
  if (!stats.isDirectory()) return
  for (const name of await readdir(path)) {
    await restrictPermissions(join(path, name))
  }
}

/** @param {{ electronPlatformName: string, appOutDir: string }} context */
module.exports = async function afterPack({ electronPlatformName, appOutDir }) {
  if (electronPlatformName === 'linux') await restrictPermissions(appOutDir)
}
