import './index.css'

import {
  DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  FolderInput,
  FolderOpen,
  FolderPlus,
  History,
  Lock,
  Pencil,
  Upload,
  X
} from 'lucide-react'
import classNames from 'classnames'
import type { GameInfo } from 'common/types'
import type {
  GameFileEntry,
  GameFileOp,
  GameFilesOpResponse,
  GameFilesProgress,
  GameFilesSource,
  GameFilesSourceState
} from 'common/types/gameFiles'
import Alert from 'frontend/components/UI/Alert'
import Button from 'frontend/components/UI/Button'
import CountBadge from 'frontend/components/UI/CountBadge'
import EmptyState from 'frontend/components/UI/EmptyState'
import Icon from 'frontend/components/UI/Icon'
import ProgressBar from 'frontend/components/UI/ProgressBar'
import Skeleton from 'frontend/components/UI/Skeleton'
import Breadcrumbs, { type DropHandlers } from './Breadcrumbs'
import FileList from './FileList'
import HistorySheet from './HistorySheet'
import MoveDialog from './MoveDialog'
import RowMenu, { type RowMenuItem } from './RowMenu'
import type { GameFilesSourcesState } from './useGameFilesSources'
import {
  getRuntimeBusyReason,
  useGameRuntime
} from 'frontend/screens/Game/useGameRuntime'
import {
  getShorekeeperActionKind,
  useShorekeeperTransfers
} from 'frontend/state/ShorekeeperTransfers'
import {
  MOVE_MIME,
  applySelection,
  baseName,
  buildCrumbs,
  cleanIpcError,
  isGameRunningError,
  isSameOrInside,
  joinRel,
  parentRel,
  parseCopySummary,
  type NameProblem,
  type SelectionMods
} from './utils'

interface GameFilesTabProps {
  gameInfo: GameInfo
  sourcesState: GameFilesSourcesState
  /** The game is launching or running, so its files are locked. */
  gameRunning: boolean
}

type Busy = 'copy' | 'move' | 'rename' | 'create' | 'undo' | 'apply'

interface Outcome {
  tone: 'success' | 'info'
  message: string
  /** Newest last; undone in reverse. */
  undoOps: Array<{ id: string; source: GameFilesSource }>
  /** The Shorekeeper copy-in this result came from, so it can be applied to this PC. */
  applyFromNasOp?: string
}

interface MenuState {
  x: number
  y: number
  rels: string[]
}

const SKELETON_ROWS = 6

function hasFiles(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

export default function GameFilesTab({
  gameInfo,
  sourcesState,
  gameRunning
}: GameFilesTabProps) {
  const { t, i18n } = useTranslation('gamepage')
  const locale = i18n.language
  const appName = gameInfo.app_name
  const runner = gameInfo.runner

  // What each side can do. Before sources() answers (or if it throws) an
  // installed game still gets its local side.
  const sources = useMemo<{
    local: GameFilesSourceState
    nas: GameFilesSourceState
  }>(() => {
    if (sourcesState.sources) return sourcesState.sources
    return {
      local: gameInfo.is_installed
        ? { available: true }
        : {
            available: false,
            reason: t('gameFiles.reason.notInstalled', 'Not installed')
          },
      nas: {
        available: false,
        reason: sourcesState.failed
          ? t('gameFiles.reason.nasUnreachable', 'Shorekeeper isn’t reachable')
          : t('gameFiles.reason.nasChecking', 'Checking Shorekeeper…')
      }
    }
  }, [sourcesState, gameInfo.is_installed, t])

  const [source, setSource] = useState<GameFilesSource>(
    sources.local.available || !sources.nas.available ? 'local' : 'nas'
  )
  // Follow the data when the chosen side stops being available
  useEffect(() => {
    if (sources[source].available) return
    const other: GameFilesSource = source === 'local' ? 'nas' : 'local'
    if (sources[other].available) setSource(other)
  }, [sources, source])

  const sourceAvailable = sources[source].available
  const rootLabel =
    source === 'nas'
      ? t('gameFiles.root.nas', 'Shorekeeper copy')
      : t('gameFiles.root.local', 'Game folder')

  const [relDir, setRelDir] = useState('')
  const [listing, setListing] = useState<{
    entries: GameFileEntry[]
    truncated: boolean
  } | null>(null)
  const [loading, setLoading] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const reload = useCallback(() => setReloadNonce((value) => value + 1), [])

  const [selected, setSelected] = useState<string[]>([])
  const [anchor, setAnchor] = useState<string | null>(null)
  const [activeRel, setActiveRel] = useState<string | null>(null)
  const [renamingRel, setRenamingRel] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  const [busy, setBusy] = useState<Busy | null>(null)
  const [progress, setProgress] = useState<GameFilesProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [runningHint, setRunningHint] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [ops, setOps] = useState<GameFileOp[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [undoErrors, setUndoErrors] = useState<Record<string, string>>({})
  const [undoingId, setUndoingId] = useState<string | null>(null)

  const [menu, setMenu] = useState<MenuState | null>(null)
  const [moveRels, setMoveRels] = useState<string[] | null>(null)

  const [dropActive, setDropActive] = useState(false)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const dragDepth = useRef(0)
  const dragging = useRef<string[] | null>(null)

  const panelRef = useRef<HTMLElement>(null)
  const sheetRef = useRef<HTMLElement>(null)
  const historyButtonRef = useRef<HTMLButtonElement>(null)

  const runtime = useGameRuntime(appName)
  const actionKind = useShorekeeperTransfers((state) =>
    getShorekeeperActionKind(state, appName)
  )
  const operationReason =
    runtime.operation !== null || actionKind === 'offload'
      ? getRuntimeBusyReason(t, { ...runtime, running: false }, actionKind)
      : null
  const locked =
    gameRunning || runningHint || runtime.running || operationReason !== null
  const lockedText =
    operationReason ??
    t('gameFiles.runningNotice', 'Close the game to change its files')
  const blocked = locked || busy !== null || !sourceAvailable
  const entries = useMemo(() => listing?.entries ?? [], [listing])

  // A game that finished no longer holds its files
  useEffect(() => {
    if (!gameRunning) setRunningHint(false)
  }, [gameRunning])

  // Switching side starts from that side's root
  const firstSource = useRef(source)
  useEffect(() => {
    if (firstSource.current === source) return
    firstSource.current = source
    setRelDir('')
    setListing(null)
    setSelected([])
    setAnchor(null)
    setActiveRel(null)
    setRenamingRel(null)
    setCreating(false)
    setOutcome(null)
    setError(null)
    setOps([])
    setUndoErrors({})
  }, [source])

  // Listing. Also read again when a game closes or an operation ends: both
  // change the files.
  useEffect(() => {
    if (!sourceAvailable) {
      setListing(null)
      setListError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    void (async () => {
      try {
        const result = await window.api.gameFiles.list(
          appName,
          runner,
          relDir,
          source
        )
        if (cancelled) return
        if (result.ok) {
          setListing({ entries: result.entries, truncated: result.truncated })
          setListError(null)
        } else {
          setListing(null)
          setListError(result.error)
        }
      } catch (caught) {
        if (cancelled) return
        setListing(null)
        setListError(cleanIpcError(caught))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [
    appName,
    runner,
    source,
    relDir,
    reloadNonce,
    sourceAvailable,
    runtime.running,
    runtime.operation
  ])

  // History
  const loadHistory = useCallback(async () => {
    if (!sourceAvailable) return
    setHistoryLoading(true)
    try {
      const result = await window.api.gameFiles.history(appName, runner, source)
      if (result.ok) {
        setOps(
          [...result.ops].sort(
            (a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()
          )
        )
        setHistoryError(null)
      } else {
        setHistoryError(result.error)
      }
    } catch (caught) {
      setHistoryError(cleanIpcError(caught))
    } finally {
      setHistoryLoading(false)
    }
  }, [appName, runner, source, sourceAvailable])

  useEffect(() => {
    void loadHistory()
  }, [loadHistory, runtime.running, runtime.operation])

  // Copy progress
  useEffect(() => {
    return window.api.gameFiles.onProgress?.((_event, update) => {
      if (update.appName !== appName) return
      if ((update.source ?? 'local') !== source) return
      setProgress(update)
    })
  }, [appName, source])

  // ---- helpers ------------------------------------------------------------

  const fail = useCallback((message: string) => {
    if (isGameRunningError(message)) setRunningHint(true)
    else setError(message)
  }, [])

  const describeProblem = useCallback(
    (problem: NameProblem) => {
      switch (problem) {
        case 'empty':
          return t('gameFiles.name.empty', 'Type a name.')
        case 'dots':
          return t(
            'gameFiles.name.dots',
            '“.” and “..” can’t be used as names.'
          )
        case 'invalid':
          return t('gameFiles.name.invalid', 'Names can’t contain / or \\.')
        case 'tooLong':
          return t('gameFiles.name.tooLong', 'That name is too long.')
        case 'exists':
          return t(
            'gameFiles.name.exists',
            'Something with that name is already here.'
          )
      }
    },
    [t]
  )

  const folderLabel = useCallback(
    (dir: string) => (dir ? baseName(dir) : rootLabel),
    [rootLabel]
  )

  const copyMessage = useCallback(
    (op: GameFileOp): string => {
      const counts = parseCopySummary(op.summary)
      if (!counts) return op.summary
      const count = counts.created + counts.replaced
      if (counts.replaced > 0) {
        return t('gameFiles.copied.replaced', {
          count,
          replaced: counts.replaced,
          defaultValue_one: 'Copied {{count}} file · replaced {{replaced}}',
          defaultValue_other: 'Copied {{count}} files · replaced {{replaced}}'
        })
      }
      return t('gameFiles.copied', {
        count,
        defaultValue_one: 'Copied {{count}} file',
        defaultValue_other: 'Copied {{count}} files'
      })
    },
    [t]
  )

  const clearSelection = useCallback(() => {
    setSelected([])
    setAnchor(null)
  }, [])

  const focusRow = useCallback((rel: string) => {
    const rows =
      panelRef.current?.querySelectorAll<HTMLElement>('[data-rel]') ?? []
    for (const row of rows) {
      if (row.dataset.rel === rel) {
        row.focus()
        return
      }
    }
  }, [])

  // ---- navigation & selection ---------------------------------------------

  const navigate = useCallback(
    (rel: string) => {
      if (rel === relDir) return
      setRelDir(rel)
      clearSelection()
      setActiveRel(null)
      setRenamingRel(null)
      setCreating(false)
      setError(null)
    },
    [relDir, clearSelection]
  )

  const selectRow = useCallback(
    (rel: string, mods: SelectionMods) => {
      const next = applySelection(entries, { selected, anchor }, rel, mods)
      setSelected(next.selected)
      setAnchor(next.anchor)
      setActiveRel(rel)
    },
    [entries, selected, anchor]
  )

  // ---- operations ---------------------------------------------------------

  const runOp = useCallback(
    async (
      kind: Busy,
      call: () => Promise<GameFilesOpResponse>
    ): Promise<GameFileOp | null> => {
      setBusy(kind)
      setError(null)
      setOutcome(null)
      try {
        const result = await call()
        if (!result.ok) {
          fail(result.error)
          return null
        }
        setRunningHint(false)
        return result.op
      } catch (caught) {
        fail(cleanIpcError(caught))
        return null
      } finally {
        setBusy(null)
      }
    },
    [fail]
  )

  const copyPaths = useCallback(
    async (paths: string[]) => {
      setProgress(null)
      const op = await runOp('copy', () =>
        window.api.gameFiles.copyIn(appName, runner, paths, relDir, source)
      )
      setProgress(null)
      if (!op) return
      reload()
      void loadHistory()
      setOutcome({
        tone: 'success',
        message: copyMessage(op),
        undoOps: [{ id: op.id, source }],
        applyFromNasOp:
          source === 'nas' && sources.local.available ? op.id : undefined
      })
    },
    [
      appName,
      runner,
      relDir,
      source,
      sources.local.available,
      runOp,
      reload,
      loadHistory,
      copyMessage
    ]
  )

  const moveItems = useCallback(
    async (rels: string[], destDir: string) => {
      const todo = rels.filter(
        (rel) => parentRel(rel) !== destDir && !isSameOrInside(rel, destDir)
      )
      if (todo.length === 0) return
      setBusy('move')
      setError(null)
      setOutcome(null)
      const done: GameFileOp[] = []
      try {
        for (const rel of todo) {
          const result = await window.api.gameFiles.move(
            appName,
            runner,
            rel,
            destDir,
            source
          )
          if (!result.ok) {
            fail(result.error)
            break
          }
          done.push(result.op)
        }
      } catch (caught) {
        fail(cleanIpcError(caught))
      } finally {
        setBusy(null)
      }
      if (done.length === 0) return
      reload()
      void loadHistory()
      clearSelection()
      const dest = folderLabel(destDir)
      setOutcome({
        tone: 'success',
        message:
          done.length === 1
            ? t('gameFiles.moved.one', 'Moved “{{name}}” into “{{dest}}”', {
                name: baseName(todo[0]),
                dest
              })
            : t('gameFiles.moved.many', {
                count: done.length,
                dest,
                defaultValue_other: 'Moved {{count}} items into “{{dest}}”'
              }),
        undoOps: done.map((op) => ({ id: op.id, source }))
      })
    },
    [
      appName,
      runner,
      source,
      fail,
      reload,
      loadHistory,
      clearSelection,
      folderLabel,
      t
    ]
  )

  const submitRename = useCallback(
    async (rel: string, name: string): Promise<string | null> => {
      setBusy('rename')
      try {
        const result = await window.api.gameFiles.rename(
          appName,
          runner,
          rel,
          name,
          source
        )
        if (!result.ok) {
          if (isGameRunningError(result.error)) setRunningHint(true)
          return result.error
        }
        const next = joinRel(parentRel(rel), name)
        setRenamingRel(null)
        setSelected([next])
        setAnchor(next)
        setActiveRel(next)
        setOutcome({
          tone: 'success',
          message: t('gameFiles.renamed', 'Renamed “{{from}}” to “{{to}}”', {
            from: baseName(rel),
            to: name
          }),
          undoOps: [{ id: result.op.id, source }]
        })
        reload()
        void loadHistory()
        return null
      } catch (caught) {
        return cleanIpcError(caught)
      } finally {
        setBusy(null)
      }
    },
    [appName, runner, source, reload, loadHistory, t]
  )

  const submitCreate = useCallback(
    async (name: string): Promise<string | null> => {
      setBusy('create')
      try {
        const result = await window.api.gameFiles.createFolder(
          appName,
          runner,
          relDir,
          name,
          source
        )
        if (!result.ok) {
          if (isGameRunningError(result.error)) setRunningHint(true)
          return result.error
        }
        const created = joinRel(relDir, name)
        setCreating(false)
        setSelected([created])
        setAnchor(created)
        setActiveRel(created)
        setOutcome({
          tone: 'success',
          message: t('gameFiles.created', 'Created folder “{{name}}”', {
            name
          }),
          undoOps: [{ id: result.op.id, source }]
        })
        reload()
        void loadHistory()
        return null
      } catch (caught) {
        return cleanIpcError(caught)
      } finally {
        setBusy(null)
      }
    },
    [appName, runner, relDir, source, reload, loadHistory, t]
  )

  const undoOne = useCallback(
    async (opId: string, opSource: GameFilesSource): Promise<boolean> => {
      setUndoingId(opId)
      setUndoErrors((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([id]) => id !== opId))
      )
      try {
        const result = await window.api.gameFiles.undo(
          appName,
          runner,
          opId,
          opSource
        )
        if (!result.ok) {
          if (isGameRunningError(result.error)) setRunningHint(true)
          setUndoErrors((prev) => ({ ...prev, [opId]: result.error }))
          return false
        }
        return true
      } catch (caught) {
        setUndoErrors((prev) => ({ ...prev, [opId]: cleanIpcError(caught) }))
        return false
      } finally {
        setUndoingId(null)
      }
    },
    [appName, runner]
  )

  const undoFromHistory = useCallback(
    async (opId: string) => {
      setBusy('undo')
      const ok = await undoOne(opId, source)
      setBusy(null)
      if (ok) {
        reload()
        void loadHistory()
        setOutcome(null)
      }
    },
    [undoOne, source, reload, loadHistory]
  )

  const undoOutcome = useCallback(async () => {
    if (!outcome) return
    setBusy('undo')
    let allOk = true
    for (const op of [...outcome.undoOps].reverse()) {
      if (!(await undoOne(op.id, op.source))) {
        allOk = false
        break
      }
    }
    setBusy(null)
    reload()
    void loadHistory()
    if (allOk) {
      setOutcome({
        tone: 'info',
        message: t('gameFiles.undone', 'Undone. Everything is back as it was.'),
        undoOps: []
      })
    } else {
      // The reason (with the changed paths) lives under the op in History
      setHistoryOpen(true)
    }
  }, [outcome, undoOne, reload, loadHistory, t])

  const applyToLocal = useCallback(
    async (nasOpId: string) => {
      setBusy('apply')
      setError(null)
      try {
        const result = await window.api.gameFiles.applyToLocal(
          appName,
          runner,
          nasOpId
        )
        if (!result.ok) {
          fail(result.error)
          return
        }
        setOutcome({
          tone: 'success',
          message: t('gameFiles.applied', 'Applied to this PC too. {{what}}', {
            what: copyMessage(result.op)
          }),
          undoOps: [{ id: result.op.id, source: 'local' }]
        })
      } catch (caught) {
        fail(cleanIpcError(caught))
      } finally {
        setBusy(null)
      }
    },
    [appName, runner, fail, copyMessage, t]
  )

  const openInFileManager = useCallback(
    async (rel: string) => {
      try {
        const result = await window.api.gameFiles.openInFileManager(
          appName,
          runner,
          rel,
          source
        )
        if (!result.ok) setError(result.error)
      } catch (caught) {
        setError(cleanIpcError(caught))
      }
    },
    [appName, runner, source]
  )

  // ---- drop from the OS ---------------------------------------------------

  const resetOsDrag = () => {
    dragDepth.current = 0
    setDropActive(false)
  }

  const onPanelDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDropActive(true)
  }

  const onPanelDragOver = (event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = blocked ? 'none' : 'copy'
  }

  const onPanelDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDropActive(false)
  }

  const onPanelDrop = (event: DragEvent<HTMLElement>) => {
    if (!hasFiles(event)) return
    // Always stop the browser from opening the file
    event.preventDefault()
    resetOsDrag()
    if (blocked) return
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => window.api.shorekeeper.getPathForFile(file))
      .filter(Boolean)
    if (paths.length === 0) {
      setError(
        t(
          'gameFiles.dropUnreadable',
          'Couldn’t read what was dropped. Try dragging files from a folder.'
        )
      )
      return
    }
    void copyPaths(paths)
  }

  // ---- move by dragging rows ----------------------------------------------

  const canMoveInto = (rels: string[], destDir: string) =>
    rels.some(
      (rel) => parentRel(rel) !== destDir && !isSameOrInside(rel, destDir)
    )

  const getDragProps = (entry: GameFileEntry) => ({
    draggable: !blocked,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      const rels = selected.includes(entry.relPath) ? selected : [entry.relPath]
      if (!selected.includes(entry.relPath)) {
        setSelected(rels)
        setAnchor(entry.relPath)
      }
      dragging.current = rels
      event.dataTransfer.setData(MOVE_MIME, JSON.stringify(rels))
      event.dataTransfer.effectAllowed = 'move'
    },
    onDragEnd: () => {
      dragging.current = null
      setDropTarget(null)
    }
  })

  const getDropProps = (rel: string): DropHandlers => {
    const accept = (event: DragEvent<HTMLElement>) => {
      const rels = dragging.current
      if (!rels || blocked || !canMoveInto(rels, rel)) return false
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = 'move'
      return true
    }
    return {
      onDragEnter: (event) => {
        if (accept(event)) setDropTarget(rel)
      },
      onDragOver: (event) => {
        if (accept(event)) setDropTarget(rel)
      },
      onDragLeave: (event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDropTarget((current) => (current === rel ? null : current))
        }
      },
      onDrop: (event) => {
        const rels = dragging.current
        if (!accept(event) || !rels) return
        dragging.current = null
        setDropTarget(null)
        void moveItems(rels, rel)
      }
    }
  }

  // ---- row menu -----------------------------------------------------------

  const openMenu = (rel: string, anchorPoint: { x: number; y: number }) => {
    let rels = selected
    if (!selected.includes(rel)) {
      rels = [rel]
      setSelected(rels)
      setAnchor(rel)
    }
    setActiveRel(rel)
    setMenu({ ...anchorPoint, rels })
  }

  const closeMenu = useCallback(() => {
    setMenu((current) => {
      if (current && current.rels[0]) {
        const rel = current.rels[0]
        window.setTimeout(() => focusRow(rel), 0)
      }
      return null
    })
  }, [focusRow])

  const menuItems = (): RowMenuItem[] => {
    if (!menu) return []
    const single =
      menu.rels.length === 1
        ? entries.find((entry) => entry.relPath === menu.rels[0])
        : undefined
    const lockedTitle = locked ? lockedText : undefined
    const items: RowMenuItem[] = []
    if (single?.isDir) {
      items.push({
        id: 'open',
        label: t('gameFiles.menu.open', 'Open'),
        glyph: FolderOpen,
        onSelect: () => navigate(single.relPath)
      })
    }
    if (single) {
      items.push({
        id: 'rename',
        label: t('gameFiles.menu.rename', 'Rename'),
        glyph: Pencil,
        disabled: blocked,
        title: lockedTitle,
        onSelect: () => {
          setCreating(false)
          setRenamingRel(single.relPath)
        }
      })
    }
    items.push({
      id: 'move',
      label:
        menu.rels.length > 1
          ? t('gameFiles.menu.moveMany', 'Move {{count}} items to…', {
              count: menu.rels.length
            })
          : t('gameFiles.menu.move', 'Move to…'),
      glyph: FolderInput,
      disabled: blocked,
      title: lockedTitle,
      onSelect: () => setMoveRels(menu.rels)
    })
    if (single) {
      items.push({
        id: 'show',
        label: t('gameFiles.menu.show', 'Show in file manager'),
        glyph: FolderOpen,
        disabled: !sourceAvailable,
        onSelect: () => void openInFileManager(single.relPath)
      })
    }
    return items
  }

  // ---- history sheet focus ------------------------------------------------

  const firstHistoryRender = useRef(true)
  useEffect(() => {
    if (firstHistoryRender.current) {
      firstHistoryRender.current = false
      return
    }
    if (historyOpen) sheetRef.current?.focus()
    else historyButtonRef.current?.focus()
  }, [historyOpen])

  // ---- render -------------------------------------------------------------

  const crumbs = buildCrumbs(relDir, rootLabel)
  const currentFolderName = folderLabel(relDir)
  const dropText =
    source === 'nas'
      ? t(
          'gameFiles.drop.nas',
          'Drop to copy into the Shorekeeper copy — future installs get it too'
        )
      : t('gameFiles.drop.local', 'Drop to copy into “{{folder}}”', {
          folder: currentFolderName
        })
  const dropSubtext =
    source === 'nas' && relDir
      ? t('gameFiles.drop.inFolder', 'Folder: {{folder}}', {
          folder: currentFolderName
        })
      : null
  const moveHint = dropTarget
    ? t('gameFiles.move.into', 'Move into “{{name}}”', {
        name: folderLabel(dropTarget)
      })
    : ''
  const announce = dropActive ? (blocked ? lockedText : dropText) : moveHint

  const showSkeleton = loading && !listing && sourceAvailable
  const isEmpty = !!listing && entries.length === 0 && !creating
  const unavailableNotes = (['local', 'nas'] as const).filter(
    (side) => !sources[side].available && sources[side].reason
  )
  const progressPercent =
    progress && progress.total > 0
      ? (progress.done / progress.total) * 100
      : undefined

  const sourceButtons: Array<{ value: GameFilesSource; label: string }> = [
    { value: 'local', label: t('gameFiles.source.local', 'This PC') },
    { value: 'nas', label: t('gameFiles.source.nas', 'Shorekeeper') }
  ]

  const sideLabel = (side: 'local' | 'nas') =>
    side === 'nas'
      ? t('gameFiles.source.nas', 'Shorekeeper')
      : t('gameFiles.source.local', 'This PC')

  return (
    <section
      ref={panelRef}
      className={classNames('gameFiles', {
        'gameFiles--dropping': dropActive
      })}
      aria-label={t('gameFiles.title', 'Game files')}
      onDragEnter={onPanelDragEnter}
      onDragOver={onPanelDragOver}
      onDragLeave={onPanelDragLeave}
      onDrop={onPanelDrop}
    >
      <header className="gameFiles__bar">
        <div
          className="gameFiles__sources"
          role="group"
          aria-label={t('gameFiles.source.label', 'Which copy to show')}
        >
          {sourceButtons.map((item) => {
            const state = sources[item.value]
            return (
              <button
                key={item.value}
                type="button"
                className={classNames('gameFiles__seg', {
                  'gameFiles__seg--active': source === item.value
                })}
                aria-pressed={source === item.value}
                disabled={!state.available}
                aria-describedby={
                  !state.available && state.reason
                    ? `gameFilesNote-${item.value}`
                    : undefined
                }
                onClick={() => setSource(item.value)}
              >
                {item.label}
              </button>
            )
          })}
        </div>
        <div className="gameFiles__actions">
          <Button
            variant="secondary"
            size="sm"
            icon={<Icon glyph={FolderPlus} size="md" />}
            disabled={blocked}
            title={locked ? lockedText : undefined}
            onClick={() => {
              setRenamingRel(null)
              setCreating(true)
            }}
          >
            {t('gameFiles.newFolder', 'New folder')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="gameFiles__fmButton"
            aria-label={t('gameFiles.openFileManager', 'Open in file manager')}
            title={t('gameFiles.openFileManager', 'Open in file manager')}
            icon={<Icon glyph={FolderOpen} size="md" />}
            disabled={!sourceAvailable}
            onClick={() => void openInFileManager(relDir)}
          >
            {t('gameFiles.openFileManager', 'Open in file manager')}
          </Button>
          <Button
            ref={historyButtonRef}
            variant="secondary"
            size="sm"
            icon={<Icon glyph={History} size="md" />}
            aria-expanded={historyOpen}
            aria-controls="gameFilesHistory"
            disabled={!sourceAvailable}
            onClick={() => setHistoryOpen((open) => !open)}
          >
            {t('gameFiles.historyButton', 'History')}
            <CountBadge
              count={ops.length}
              label={t('gameFiles.history.count', '{{count}} changes', {
                count: ops.length
              })}
            />
          </Button>
        </div>
      </header>

      <div className="gameFiles__notes">
        {unavailableNotes.map((side) => (
          <p
            key={side}
            id={`gameFilesNote-${side}`}
            className="gameFiles__note"
          >
            {/* Skip the label when the reason already names the source
                ("Shorekeeper offline"), so it doesn't read twice. */}
            {!sources[side].reason
              ?.toLowerCase()
              .includes(sideLabel(side).toLowerCase()) && (
              <>
                <strong>{sideLabel(side)}:</strong>{' '}
              </>
            )}
            {sources[side].reason}
          </p>
        ))}
        {sourceAvailable && sources[source].rootLabel && (
          <p className="gameFiles__note gameFiles__note--path">
            <span title={sources[source].rootLabel}>
              {sources[source].rootLabel}
            </span>
          </p>
        )}
      </div>

      {sourceAvailable && (
        <Breadcrumbs
          label={t('gameFiles.crumbs', 'Folder path')}
          crumbs={crumbs}
          dropTarget={dropTarget}
          getDropProps={getDropProps}
          onNavigate={navigate}
        />
      )}

      <div className="gameFiles__alerts">
        {locked && (
          <Alert variant="info" glyph={Lock}>
            {lockedText}
          </Alert>
        )}
        {error && (
          <Alert
            variant="error"
            actions={
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('gameFiles.dismiss', 'Dismiss')}
                icon={<Icon glyph={X} size="md" />}
                onClick={() => setError(null)}
              />
            }
          >
            {error}
          </Alert>
        )}
        {listError && (
          <Alert
            variant="error"
            actions={
              relDir ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => navigate('')}
                >
                  {t('gameFiles.backToTop', 'Back to the top')}
                </Button>
              ) : (
                <Button variant="secondary" size="sm" onClick={reload}>
                  {t('gameFiles.retry', 'Try again')}
                </Button>
              )
            }
          >
            {listError}
          </Alert>
        )}
        {busy === 'copy' && (
          <div className="gameFiles__progress">
            <div className="gameFiles__progressText">
              <span>
                {t('gameFiles.copying', 'Copying into “{{folder}}”…', {
                  folder: currentFolderName
                })}
              </span>
              {progress && progress.total > 0 && (
                <span className="gameFiles__progressCount">
                  {t('gameFiles.progress', '{{done}} of {{total}}', {
                    done: progress.done,
                    total: progress.total
                  })}
                </span>
              )}
            </div>
            <ProgressBar
              value={progressPercent}
              label={t('gameFiles.copyProgress', 'Copy progress')}
            />
            {progress?.current && (
              <span
                className="gameFiles__progressFile"
                title={progress.current}
              >
                {progress.current}
              </span>
            )}
          </div>
        )}
        {busy === 'apply' && (
          <div className="gameFiles__progress">
            <span>
              {t('gameFiles.applying', 'Copying the same files to this PC…')}
            </span>
            <ProgressBar label={t('gameFiles.copyProgress', 'Copy progress')} />
          </div>
        )}
        {outcome && (
          <Alert
            variant={outcome.tone}
            actions={
              <>
                {outcome.undoOps.length > 0 && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy !== null || locked}
                    title={locked ? lockedText : undefined}
                    onClick={() => void undoOutcome()}
                  >
                    {t('gameFiles.undo', 'Undo')}
                  </Button>
                )}
                {outcome.applyFromNasOp && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={blocked}
                    onClick={() => void applyToLocal(outcome.applyFromNasOp!)}
                  >
                    {t('gameFiles.applyToLocal', 'Apply to this PC too')}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t('gameFiles.dismiss', 'Dismiss')}
                  icon={<Icon glyph={X} size="md" />}
                  onClick={() => setOutcome(null)}
                />
              </>
            }
          >
            {outcome.message}
          </Alert>
        )}
        {listing?.truncated && (
          <Alert variant="info">
            {t('gameFiles.truncated', 'Showing the first 5000 items')}
          </Alert>
        )}
      </div>

      {sourceAvailable ? (
        <div className="gameFiles__body">
          <div className="gameFiles__main">
            {showSkeleton ? (
              <div className="gameFiles__skeleton" aria-hidden="true">
                {Array.from({ length: SKELETON_ROWS }, (_, index) => (
                  <Skeleton key={index} height="var(--gamefiles-row, 44px)" />
                ))}
              </div>
            ) : isEmpty ? (
              <EmptyState
                glyph={Upload}
                title={t('gameFiles.empty.title', 'This folder is empty')}
                description={t(
                  'gameFiles.empty.description',
                  'Drag patch files here to copy them in.'
                )}
              />
            ) : listing ? (
              <FileList
                entries={entries}
                locale={locale}
                selected={selected}
                activeRel={activeRel}
                busy={loading}
                readOnly={blocked}
                renamingRel={renamingRel}
                creating={creating}
                dropTarget={dropTarget}
                describeProblem={describeProblem}
                onRowClick={selectRow}
                onKeyboardSelect={selectRow}
                onOpenFolder={(entry) => navigate(entry.relPath)}
                onGoUp={() => {
                  if (relDir) navigate(parentRel(relDir))
                }}
                onStartRename={(rel) => {
                  setCreating(false)
                  setRenamingRel(rel)
                }}
                onRenameSubmit={submitRename}
                onRenameCancel={() => setRenamingRel(null)}
                onCreateSubmit={submitCreate}
                onCreateCancel={() => setCreating(false)}
                onMenu={openMenu}
                onSelectAll={() => {
                  setSelected(entries.map((entry) => entry.relPath))
                  setAnchor(entries[0]?.relPath ?? null)
                }}
                onClearSelection={clearSelection}
                getDragProps={getDragProps}
                getDropProps={getDropProps}
              />
            ) : null}
          </div>

          {historyOpen && (
            <div id="gameFilesHistory" className="gameFiles__sheetWrap">
              <HistorySheet
                ref={sheetRef}
                ops={ops}
                loading={historyLoading}
                loadError={historyError}
                locale={locale}
                undoingId={undoingId}
                undoErrors={undoErrors}
                readOnly={locked || busy !== null}
                onUndo={(opId) => void undoFromHistory(opId)}
                onClose={() => setHistoryOpen(false)}
              />
            </div>
          )}
        </div>
      ) : (
        <EmptyState
          glyph={Lock}
          title={t('gameFiles.unavailable.title', 'This copy isn’t available')}
          description={sources[source].reason}
        />
      )}

      <div className="gameFiles__srOnly" role="status" aria-live="polite">
        {announce}
      </div>

      {dropTarget && (
        <div className="gameFiles__moveHint" aria-hidden="true">
          {moveHint}
        </div>
      )}

      {dropActive && (
        <div
          className={classNames('gameFiles__overlay', {
            'gameFiles__overlay--blocked': blocked
          })}
          aria-hidden="true"
        >
          <div className="gameFiles__overlayCard">
            <Icon glyph={blocked ? Lock : Upload} size="xl" />
            <p className="gameFiles__overlayTitle">
              {blocked ? lockedText : dropText}
            </p>
            {!blocked && dropSubtext && (
              <p className="gameFiles__overlaySub">{dropSubtext}</p>
            )}
          </div>
        </div>
      )}

      {menu && (
        <RowMenu
          x={menu.x}
          y={menu.y}
          label={t('gameFiles.menu.label', 'File actions')}
          items={menuItems()}
          onClose={closeMenu}
        />
      )}

      {moveRels && (
        <MoveDialog
          appName={appName}
          runner={runner}
          source={source}
          rootLabel={rootLabel}
          startDir={relDir}
          moving={moveRels}
          onClose={() => setMoveRels(null)}
          onConfirm={(destDir) => {
            const rels = moveRels
            setMoveRels(null)
            void moveItems(rels, destDir)
          }}
        />
      )}
    </section>
  )
}
