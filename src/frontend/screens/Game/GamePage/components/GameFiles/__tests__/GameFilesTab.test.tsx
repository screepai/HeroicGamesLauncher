/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import GameFilesTab from '..'
import type { GameInfo } from 'common/types'
import type {
  GameFileEntry,
  GameFileOp,
  GameFilesSourcesResponse
} from 'common/types/gameFiles'

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, fallback?: unknown, options?: Record<string, unknown>) => {
      let text: string
      if (typeof fallback === 'string') {
        text = fallback
      } else {
        const object = (fallback ?? options ?? {}) as Record<string, unknown>
        text = String(
          (object.count === 1 ? object.defaultValue_one : undefined) ??
            object.defaultValue_other ??
            key
        )
      }
      const values = {
        ...((typeof fallback === 'object' ? fallback : {}) as object),
        ...(options ?? {})
      } as Record<string, unknown>
      return text.replace(/{{(\w+)}}/g, (_, name: string) =>
        String(values[name] ?? '')
      )
    }
  })
}))

const gameInfo = {
  app_name: 'game',
  runner: 'sideload',
  title: 'Game',
  is_installed: true
} as GameInfo

const entry = (name: string, isDir = false, dir = ''): GameFileEntry => ({
  name,
  relPath: dir ? `${dir}/${name}` : name,
  isDir,
  size: isDir ? 0 : 2048,
  mtimeMs: Date.now() - 3600_000
})

const op = (summary: string): GameFileOp => ({
  id: `op-${summary}`,
  kind: 'copy-in',
  at: new Date().toISOString(),
  summary,
  undoable: true,
  undone: false
})

const bothSources: GameFilesSourcesResponse = {
  local: { available: true, rootLabel: '/games/game' },
  nas: { available: false, reason: 'Shorekeeper offline' }
}

function installApi(overrides: Record<string, jest.Mock> = {}) {
  const gameFiles = {
    list: jest.fn(async (_a: string, _r: string, relDir: string) => ({
      ok: true,
      relDir,
      truncated: false,
      entries:
        relDir === ''
          ? [entry('data', true), entry('game.exe'), entry('readme.txt')]
          : [entry('patch.xp3', false, relDir)]
    })),
    history: jest.fn(async () => ({ ok: true, ops: [] })),
    rename: jest.fn(async () => ({ ok: true, op: op('rename') })),
    copyIn: jest.fn(async () => ({
      ok: true,
      op: op('Copy 2 items into game root (9 new, 3 overwritten)')
    })),
    undo: jest.fn(async () => ({ ok: true, op: op('undo') })),
    move: jest.fn(),
    createFolder: jest.fn(),
    applyToLocal: jest.fn(),
    openInFileManager: jest.fn(async () => ({ ok: true })),
    onProgress: jest.fn(() => () => undefined),
    ...overrides
  }
  Object.assign(window, {
    api: {
      gameFiles,
      shorekeeper: { getPathForFile: (file: File) => `/tmp/${file.name}` }
    }
  })
  return gameFiles
}

const renderTab = (gameRunning = false) =>
  render(
    <GameFilesTab
      gameInfo={gameInfo}
      sourcesState={{ sources: bothSources, failed: false, refresh: jest.fn() }}
      gameRunning={gameRunning}
    />
  )

describe('GameFilesTab', () => {
  it('lists folders first and opens one with a double click', async () => {
    const api = installApi()
    renderTab()

    expect(await screen.findByText('readme.txt')).toBeTruthy()
    const rows = screen.getAllByRole('row')
    expect(rows[1].textContent).toContain('data')

    fireEvent.doubleClick(screen.getByText('data'))
    expect(await screen.findByText('patch.xp3')).toBeTruthy()
    expect(api.list).toHaveBeenLastCalledWith(
      'game',
      'sideload',
      'data',
      'local'
    )
    expect(screen.getByRole('button', { name: 'data' })).toBeTruthy()
  })

  it('disables the unavailable side and says why', async () => {
    installApi()
    renderTab()
    await screen.findByText('readme.txt')

    expect(screen.getByRole('button', { name: 'Shorekeeper' })).toHaveProperty(
      'disabled',
      true
    )
    expect(screen.getByText('Shorekeeper offline')).toBeTruthy()
  })

  it('renames inline, validating before it calls the backend', async () => {
    const api = installApi()
    renderTab()
    const row = (await screen.findByText('readme.txt')).closest(
      '[role="row"]'
    ) as HTMLElement

    fireEvent.keyDown(row, { key: 'F2' })
    const input = await screen.findByLabelText('New name for readme.txt')

    fireEvent.change(input, { target: { value: 'GAME.EXE' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(
      await screen.findByText('Something with that name is already here.')
    ).toBeTruthy()
    expect(api.rename).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: 'notes.txt' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(api.rename).toHaveBeenCalledWith(
        'game',
        'sideload',
        'readme.txt',
        'notes.txt',
        'local'
      )
    )
    expect(
      await screen.findByText('Renamed “readme.txt” to “notes.txt”')
    ).toBeTruthy()
  })

  it('cancels a rename with Escape', async () => {
    const api = installApi()
    renderTab()
    const row = (await screen.findByText('readme.txt')).closest(
      '[role="row"]'
    ) as HTMLElement
    fireEvent.keyDown(row, { key: 'F2' })
    const input = await screen.findByLabelText('New name for readme.txt')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByLabelText('New name for readme.txt')).toBeNull()
    expect(api.rename).not.toHaveBeenCalled()
  })

  it('copies dropped files in and offers Undo with the counts', async () => {
    const api = installApi()
    const { container } = renderTab()
    await screen.findByText('readme.txt')
    const panel = container.querySelector('section') as HTMLElement
    const file = new File(['x'], 'patch.rar')
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: '' }

    fireEvent.dragEnter(panel, { dataTransfer })
    expect(
      await screen.findAllByText('Drop to copy into “Game folder”')
    ).toBeTruthy()

    await act(async () => {
      fireEvent.drop(panel, { dataTransfer })
    })
    await waitFor(() =>
      expect(api.copyIn).toHaveBeenCalledWith(
        'game',
        'sideload',
        ['/tmp/patch.rar'],
        '',
        'local'
      )
    )
    expect(await screen.findByText('Copied 12 files · replaced 3')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(api.undo).toHaveBeenCalled())
    expect(await screen.findByText(/Undone/)).toBeTruthy()
  })

  it('locks every change while the game is running', async () => {
    const api = installApi()
    const { container } = renderTab(true)
    await screen.findByText('readme.txt')

    expect(screen.getByText('Close the game to change its files')).toBeTruthy()
    expect(screen.getByRole('button', { name: /New folder/ })).toHaveProperty(
      'disabled',
      true
    )

    const panel = container.querySelector('section') as HTMLElement
    const dataTransfer = {
      types: ['Files'],
      files: [new File(['x'], 'patch.rar')]
    }
    await act(async () => {
      fireEvent.drop(panel, { dataTransfer })
    })
    expect(api.copyIn).not.toHaveBeenCalled()
  })

  it('shows undo errors as a list of the changed paths', async () => {
    installApi({
      history: jest.fn(async () => ({ ok: true, ops: [op('Copy "a"')] })),
      undo: jest.fn(async () => ({
        ok: false,
        error:
          'Cannot undo "Copy a" because the following path(s) changed since the operation: data/a.rpa, b.txt'
      }))
    })
    renderTab()
    await screen.findByText('readme.txt')

    fireEvent.click(screen.getByRole('button', { name: /History/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    expect(await screen.findByText('data/a.rpa')).toBeTruthy()
    expect(screen.getByText('b.txt')).toBeTruthy()
  })
})
