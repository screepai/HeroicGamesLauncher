import type { TFunction } from 'i18next'

const IPC_PREFIX = /^Error invoking remote method '[^']+':\s*/
const ERROR_NAME_PREFIX = /^(?:[A-Za-z]*Error:\s*)+/
const UNREACHABLE =
  /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|network|socket hang up/i
const UNAUTHORIZED = /\b401\b|unauthori[sz]ed|forbidden|\b403\b/i
const ARCHIVE_PASSWORD = /password is required or incorrect|wrong password/i
const DESTINATION_EXISTS_NAMED = /Destination folder "(.+)" already exists/i
const DESTINATION_EXISTS = /destination folder.*already exists/i
const NO_EXTRACTOR = /No supported archive extractor/i

/**
 * Turns raw Shorekeeper/IPC failures ("Error invoking remote method …:
 * TypeError: fetch failed") into a message a reader can act on.
 */
export function describeShorekeeperError(error: unknown, t: TFunction): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const message = raw.replace(IPC_PREFIX, '').replace(ERROR_NAME_PREFIX, '')

  if (ARCHIVE_PASSWORD.test(message)) {
    return t(
      'translation:shorekeeper.error.archivePassword',
      'This archive is password-protected, or the password is wrong. Enter the correct password and try again.'
    )
  }
  const named = DESTINATION_EXISTS_NAMED.exec(message)
  if (named) {
    return t(
      'translation:shorekeeper.error.destinationExists',
      'Shorekeeper already has a folder named “{{name}}”. Rename or remove it on the NAS, then try again.',
      { name: named[1] }
    )
  }
  if (DESTINATION_EXISTS.test(message)) {
    return t(
      'translation:shorekeeper.error.destinationExistsGeneric',
      'Shorekeeper already has a folder with that name. Rename or remove it on the NAS, then try again.'
    )
  }
  if (NO_EXTRACTOR.test(message)) {
    return t(
      'translation:shorekeeper.error.noExtractor',
      'Shorekeeper can’t unpack this archive: no extractor is installed on the server. Install 7-Zip (7zz or 7z) there, or upload the game already extracted.'
    )
  }
  if (UNREACHABLE.test(message)) {
    return t(
      'translation:shorekeeper.error.unreachable',
      'Could not reach the Shorekeeper server. Check that it is running and that the server URL in Settings is correct.'
    )
  }
  if (UNAUTHORIZED.test(message)) {
    return t(
      'translation:shorekeeper.error.unauthorized',
      'Shorekeeper rejected the bearer token. Paste the current token from the server in Settings.'
    )
  }
  return (
    message.trim() ||
    t('translation:shorekeeper.panel.failed', 'Operation failed.')
  )
}
