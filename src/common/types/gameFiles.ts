export interface GameFileEntry {
  name: string
  relPath: string
  isDir: boolean
  size: number
  mtimeMs: number
}

export type GameFileOpKind = 'copy-in' | 'move' | 'rename' | 'create-folder'

export interface GameFileOp {
  id: string
  kind: GameFileOpKind
  at: string
  summary: string
  undoable: boolean
  undone: boolean
}

/** Which copy of the game the panel is working on. */
export type GameFilesSource = 'local' | 'nas'

export interface GameFilesProgress {
  appName: string
  source?: GameFilesSource
  opId: string
  done: number
  total: number
  current: string
}

export type GameFilesResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; error: string }

export type GameFilesListResponse = GameFilesResult<{
  relDir: string
  entries: GameFileEntry[]
  truncated: boolean
}>

export type GameFilesOpResponse = GameFilesResult<{
  op: GameFileOp
}>

export type GameFilesHistoryResponse = GameFilesResult<{
  ops: GameFileOp[]
}>

export type GameFilesOpenResponse = { ok: true } | { ok: false; error: string }

export interface GameFilesSourceState {
  available: boolean
  /** Why the source can't be used, e.g. "not installed", "archive on NAS", "Shorekeeper offline". */
  reason?: string
  /** Absolute root (local) or the NAS relative path, for display only. */
  rootLabel?: string
}

export type GameFilesSourcesResponse = {
  local: GameFilesSourceState
  nas: GameFilesSourceState
}

export interface GameFilesProvider {
  list(relDir: string): Promise<GameFilesListResponse>
  copyIn(
    sourcePaths: string[],
    destRelDir: string
  ): Promise<GameFilesOpResponse>
  move(fromRel: string, toRelDir: string): Promise<GameFilesOpResponse>
  rename(rel: string, newName: string): Promise<GameFilesOpResponse>
  createFolder(relDir: string, name: string): Promise<GameFilesOpResponse>
  undo(opId: string): Promise<GameFilesOpResponse>
  history(): Promise<GameFilesHistoryResponse>
}
