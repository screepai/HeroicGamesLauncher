import { addHandler } from 'backend/ipc'
import type { Runner } from 'common/types'
import type { GameFilesSource } from 'common/types/gameFiles'
import {
  applyNasGameFilesOpToLocal,
  copyInGameFiles,
  createGameFilesFolder,
  getGameFilesHistory,
  getGameFilesSources,
  listGameFiles,
  moveGameFile,
  openGameFileInFileManager,
  renameGameFile,
  undoGameFilesOp
} from '.'

addHandler(
  'gameFiles.sources',
  async (_event, appName: string, runner: Runner) =>
    getGameFilesSources(appName, runner)
)

addHandler(
  'gameFiles.applyToLocal',
  async (_event, appName: string, runner: Runner, nasOpId: string) =>
    applyNasGameFilesOpToLocal(appName, runner, nasOpId)
)

addHandler(
  'gameFiles.list',
  async (
    _event,
    appName: string,
    runner: Runner,
    relDir: string,
    source?: GameFilesSource
  ) => listGameFiles(appName, runner, relDir, source)
)

addHandler(
  'gameFiles.copyIn',
  async (
    _event,
    appName: string,
    runner: Runner,
    sources: string[],
    destRelDir: string,
    source?: GameFilesSource
  ) => copyInGameFiles(appName, runner, sources, destRelDir, source)
)

addHandler(
  'gameFiles.move',
  async (
    _event,
    appName: string,
    runner: Runner,
    fromRel: string,
    toRelDir: string,
    source?: GameFilesSource
  ) => moveGameFile(appName, runner, fromRel, toRelDir, source)
)

addHandler(
  'gameFiles.rename',
  async (
    _event,
    appName: string,
    runner: Runner,
    rel: string,
    newName: string,
    source?: GameFilesSource
  ) => renameGameFile(appName, runner, rel, newName, source)
)

addHandler(
  'gameFiles.createFolder',
  async (
    _event,
    appName: string,
    runner: Runner,
    relDir: string,
    name: string,
    source?: GameFilesSource
  ) => createGameFilesFolder(appName, runner, relDir, name, source)
)

addHandler(
  'gameFiles.undo',
  async (
    _event,
    appName: string,
    runner: Runner,
    opId: string,
    source?: GameFilesSource
  ) => undoGameFilesOp(appName, runner, opId, source)
)

addHandler(
  'gameFiles.history',
  async (_event, appName: string, runner: Runner, source?: GameFilesSource) =>
    getGameFilesHistory(appName, runner, source)
)

addHandler(
  'gameFiles.openInFileManager',
  async (
    _event,
    appName: string,
    runner: Runner,
    relPath: string,
    source?: GameFilesSource
  ) => openGameFileInFileManager(appName, runner, relPath, source)
)
