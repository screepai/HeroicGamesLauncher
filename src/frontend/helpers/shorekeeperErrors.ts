import type { TFunction } from 'i18next'

const IPC_PREFIX = /^Error invoking remote method '[^']+':\s*/
const ERROR_NAME_PREFIX = /^(?:[A-Za-z]*Error:\s*)+/
const UNREACHABLE =
  /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|network|socket hang up/i
const UNAUTHORIZED = /\b401\b|unauthori[sz]ed|forbidden|\b403\b/i

/**
 * Turns raw Shorekeeper/IPC failures ("Error invoking remote method …:
 * TypeError: fetch failed") into a message a reader can act on.
 */
export function describeShorekeeperError(error: unknown, t: TFunction): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const message = raw.replace(IPC_PREFIX, '').replace(ERROR_NAME_PREFIX, '')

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
