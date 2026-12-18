const PASSWORD_ERROR_MESSAGE = 'Archive password is required or incorrect'
const INCOMPLETE_ARCHIVE_ERROR_MESSAGE =
  'The archive is incomplete. Add the remaining parts and try again.'
const MISSING_ARCHIVE_PARTS_ERROR_MESSAGE = 'Archive parts are missing:'

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : ''
}

export function isPasswordError(error: unknown): boolean {
  return getErrorMessage(error).includes(PASSWORD_ERROR_MESSAGE)
}

export function isIncompleteArchiveError(error: unknown): boolean {
  return getErrorMessage(error).includes(INCOMPLETE_ARCHIVE_ERROR_MESSAGE)
}

export function isArchivePartsError(error: unknown): boolean {
  return (
    isIncompleteArchiveError(error) ||
    getErrorMessage(error).includes(MISSING_ARCHIVE_PARTS_ERROR_MESSAGE)
  )
}

export function isValidFolderName(folderName: string): boolean {
  const normalizedName = folderName.trim()
  const hasControlCharacter = [...normalizedName].some(
    (character) => character.charCodeAt(0) < 32
  )

  return (
    normalizedName.length > 0 &&
    normalizedName !== '.' &&
    normalizedName !== '..' &&
    !hasControlCharacter &&
    !/[<>:"/\\|?*]/.test(normalizedName) &&
    !/[. ]$/.test(normalizedName)
  )
}

export type ArchiveSelectionSummary = {
  selectedFiles: number
  selectedBytes: number
  totalFiles: number
  totalBytes: number
}

type SizedNode = {
  path: string
  isDirectory: boolean
  size: number
  children: SizedNode[]
}

/**
 * Counts the files (and their unpacked bytes) among the selected tree leaves.
 * Empty directories are leaves too but are not counted as files.
 */
export function summarizeSelection(
  tree: SizedNode[],
  selectedPaths: ReadonlySet<string>
): ArchiveSelectionSummary {
  const summary: ArchiveSelectionSummary = {
    selectedFiles: 0,
    selectedBytes: 0,
    totalFiles: 0,
    totalBytes: 0
  }

  const visit = (node: SizedNode) => {
    if (node.isDirectory && node.children.length > 0) {
      node.children.forEach(visit)
      return
    }
    if (node.isDirectory) {
      return
    }
    summary.totalFiles += 1
    summary.totalBytes += node.size
    if (selectedPaths.has(node.path)) {
      summary.selectedFiles += 1
      summary.selectedBytes += node.size
    }
  }
  tree.forEach(visit)

  return summary
}

/**
 * Shortens a long path in the middle, keeping the start (the top folder) and
 * the end (the file name and its extension). Works on code points so Japanese
 * names and emoji are never split.
 */
export function middleEllipsis(value: string, maxLength = 72): string {
  const characters = [...value]
  if (characters.length <= maxLength || maxLength < 8) {
    return value
  }

  const available = maxLength - 1
  const tail = Math.ceil(available * 0.6)
  const head = available - tail
  return `${characters.slice(0, head).join('')}…${characters
    .slice(characters.length - tail)
    .join('')}`
}

/** Stopping an extraction this long after it started asks for confirmation. */
export const CANCEL_CONFIRM_AFTER_MS = 10_000

export function shouldConfirmCancel(
  startedAt: number | null,
  now: number
): boolean {
  return startedAt !== null && now - startedAt > CANCEL_CONFIRM_AFTER_MS
}

const NOT_ENOUGH_SPACE_PATTERN = /Not enough space: needs (.+?), (.+?) free/i

/** Reads the sizes out of the backend's "Not enough space: needs X, Y free". */
export function parseNotEnoughSpaceError(
  error: unknown
): { needed: string; free: string } | null {
  const match = NOT_ENOUGH_SPACE_PATTERN.exec(getErrorMessage(error))
  return match ? { needed: match[1], free: match[2] } : null
}

export const MAX_SAVED_ARCHIVE_PASSWORDS = 20

/**
 * The list to save after a typed password worked: the effective list (so the
 * built-in default is not lost) plus the new one, without duplicates, keeping
 * the newest entries when it grows past the cap.
 */
export function addRememberedPassword(
  effective: readonly string[],
  password: string
): string[] {
  const trimmed = password.trim()
  const list = effective.filter((entry) => entry.trim().length > 0)
  if (!trimmed || list.includes(trimmed)) {
    return [...list]
  }
  return [...list, trimmed].slice(-MAX_SAVED_ARCHIVE_PASSWORDS)
}
