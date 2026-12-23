import { execFile } from 'node:child_process'
import { readFile, readlink } from 'node:fs/promises'
import { promisify } from 'node:util'
import { isLinux, isWindows } from 'backend/constants/environment'

const execFileAsync = promisify(execFile)

type LinuxWindowTool = 'kdotool' | 'hyprctl' | 'xdotool' | 'none'

let cachedLinuxTool: LinuxWindowTool | null = null

async function runQuiet(
  command: string,
  args: string[],
  timeout = 1500,
  env?: NodeJS.ProcessEnv
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout,
      windowsHide: true,
      encoding: 'utf8',
      ...(env ? { env } : {})
    })
    const trimmed = stdout.trim()
    return trimmed || null
  } catch {
    return null
  }
}

function normalizePathForMatch(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '')
}

function tokenBelongsToInstallDir(
  token: string,
  normalizedDir: string,
  isWindowsDir: boolean
): boolean {
  const trimmed = token.trim().replace(/^["']/, '').replace(/["']$/, '')
  if (!trimmed) {
    return false
  }

  if (isWindowsDir) {
    const normalizedCandidate = normalizePathForMatch(trimmed).toLowerCase()
    const lowerDir = normalizedDir.toLowerCase()
    return (
      normalizedCandidate === lowerDir ||
      normalizedCandidate.startsWith(`${lowerDir}/`)
    )
  }

  if (/^[zZ]:[\\/]/.test(trimmed)) {
    const wineStripped = normalizePathForMatch(trimmed.slice(2)).toLowerCase()
    const lowerDir = normalizedDir.toLowerCase()
    return wineStripped === lowerDir || wineStripped.startsWith(`${lowerDir}/`)
  }

  const normalizedCandidate = normalizePathForMatch(trimmed)
  return (
    normalizedCandidate === normalizedDir ||
    normalizedCandidate.startsWith(`${normalizedDir}/`)
  )
}

/**
 * Pure helper that checks whether a process command line (possibly NUL-separated)
 * or executable path points inside the game's install directory.
 */
export function processBelongsToInstallDir(
  cmdlineOrExePath: string,
  installDir: string
): boolean {
  const trimmedDir = installDir.trim().replace(/^["']/, '').replace(/["']$/, '')
  if (!trimmedDir) {
    return false
  }

  const isWindowsDir =
    /^[a-zA-Z]:[\\/]/.test(trimmedDir) || /^(\\\\|\/\/)/.test(trimmedDir)
  const normalizedDir = normalizePathForMatch(trimmedDir)
  if (!normalizedDir) {
    return false
  }

  return cmdlineOrExePath
    .split('\0')
    .some((token) =>
      tokenBelongsToInstallDir(token, normalizedDir, isWindowsDir)
    )
}

interface GameIdentity {
  appName?: string | null
  installDir?: string | null
}

/**
 * Whether a Linux process belongs to the game. Under Proton the command line
 * can use any drive letter (umu maps the library folder to S:) and the
 * executable is Wine's loader, so also check the environment Heroic launched
 * the game with and the working directory.
 */
async function pidBelongsToGame(
  pid: number,
  { appName, installDir }: GameIdentity
): Promise<boolean> {
  if (pid === process.pid) {
    return false
  }

  if (appName) {
    const environ = await readFile(`/proc/${pid}/environ`, 'utf8').catch(
      () => ''
    )
    if (environ.split('\0').includes(`HEROIC_APP_NAME=${appName}`)) {
      return true
    }
  }

  if (!installDir) {
    return false
  }

  const candidates = await Promise.all([
    readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => ''),
    readlink(`/proc/${pid}/exe`).catch(() => ''),
    readlink(`/proc/${pid}/cwd`).catch(() => '')
  ])
  return candidates.some((candidate) =>
    processBelongsToInstallDir(candidate, installDir)
  )
}

async function getLinuxGameWindowTitle(
  installDir: string
): Promise<string | null> {
  if (cachedLinuxTool === 'none') {
    return null
  }

  const toolsToTry: LinuxWindowTool[] = cachedLinuxTool
    ? [cachedLinuxTool]
    : ['hyprctl', 'kdotool', 'xdotool']

  for (const tool of toolsToTry) {
    if (tool === 'hyprctl') {
      const output = await runQuiet('hyprctl', ['clients', '-j'])
      if (output) {
        try {
          const parsed = JSON.parse(output) as unknown
          if (Array.isArray(parsed)) {
            cachedLinuxTool = 'hyprctl'
            for (const client of parsed) {
              if (!client || typeof client !== 'object') {
                continue
              }
              const { pid, title } = client as {
                pid?: unknown
                title?: unknown
              }
              const trimmedTitle = typeof title === 'string' ? title.trim() : ''
              if (
                !trimmedTitle ||
                typeof pid !== 'number' ||
                !Number.isInteger(pid) ||
                pid <= 0
              ) {
                continue
              }
              if (await pidBelongsToGame(pid, { installDir })) {
                return trimmedTitle
              }
            }
            return null
          }
        } catch {
          // try next tool
        }
      }
    } else if (tool === 'kdotool' || tool === 'xdotool') {
      const pidOutput = await runQuiet(tool, [
        'getactivewindow',
        'getwindowpid'
      ])
      if (pidOutput) {
        const pid = Number.parseInt(pidOutput, 10)
        if (Number.isInteger(pid) && pid > 0) {
          cachedLinuxTool = tool
          if (await pidBelongsToGame(pid, { installDir })) {
            return runQuiet(tool, ['getactivewindow', 'getwindowname'])
          }
          return null
        }
      }
    }
  }

  // Don't latch 'none' here: a failed pid lookup (e.g. a native Wayland window
  // is focused) must not disable the focused-window fallback for the session.
  return null
}

async function getLinuxActiveWindowTitle(): Promise<string | null> {
  if (cachedLinuxTool === 'none') {
    return null
  }

  const toolsToTry: LinuxWindowTool[] = cachedLinuxTool
    ? [cachedLinuxTool]
    : ['hyprctl', 'kdotool', 'xdotool']

  for (const tool of toolsToTry) {
    if (tool === 'hyprctl') {
      const output = await runQuiet('hyprctl', ['activewindow', '-j'])
      if (output) {
        try {
          const parsed = JSON.parse(output) as { title?: unknown }
          cachedLinuxTool = 'hyprctl'
          return typeof parsed.title === 'string' && parsed.title.trim()
            ? parsed.title.trim()
            : null
        } catch {
          // try next tool
        }
      }
    } else if (tool === 'kdotool') {
      const output = await runQuiet('kdotool', [
        'getactivewindow',
        'getwindowname'
      ])
      if (output) {
        cachedLinuxTool = 'kdotool'
        return output
      }
    } else if (tool === 'xdotool') {
      const output = await runQuiet('xdotool', [
        'getactivewindow',
        'getwindowname'
      ])
      if (output) {
        cachedLinuxTool = 'xdotool'
        return output
      }
    }
  }

  if (!cachedLinuxTool) {
    cachedLinuxTool = 'none'
  }
  return null
}

const WINDOWS_TITLE_SCRIPT = [
  'Add-Type @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public static class WinTitle {',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);',
  '}',
  '"@',
  '$h = [WinTitle]::GetForegroundWindow()',
  '$sb = New-Object System.Text.StringBuilder 512',
  '[void][WinTitle]::GetWindowText($h, $sb, $sb.Capacity)',
  '$sb.ToString()'
].join('\n')

async function getWindowsActiveWindowTitle(): Promise<string | null> {
  return runQuiet(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      WINDOWS_TITLE_SCRIPT
    ],
    2500
  )
}

const WINDOWS_GAME_TITLE_SCRIPT = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -and $_.Path -and $_.Path.StartsWith($env:HEROIC_RPC_GAME_DIR, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1 -ExpandProperty MainWindowTitle'
].join('; ')

async function getWindowsGameWindowTitle(
  installDir: string
): Promise<string | null> {
  const dirPrefix = toWindowsDirPrefix(installDir)
  if (!dirPrefix) {
    return null
  }

  return runQuiet(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      WINDOWS_GAME_TITLE_SCRIPT
    ],
    5000,
    {
      ...process.env,
      HEROIC_RPC_GAME_DIR: dirPrefix
    }
  )
}

/**
 * Best-effort reader for the currently focused desktop window title.
 * Returns null silently on unsupported environments/compositors.
 */
export async function getActiveWindowTitle(): Promise<string | null> {
  if (isLinux) {
    return getLinuxActiveWindowTitle()
  }
  if (isWindows) {
    return getWindowsActiveWindowTitle()
  }
  return null
}

/**
 * Pure helper checking whether a window title matches any of the known titles
 * for a game (used as a fallback when PID/install-dir matching is unavailable).
 */
export function titleMatchesKnownTitles(
  windowTitle: string | null | undefined,
  knownTitles?: Array<string | null | undefined>
): boolean {
  const normalizedWindow = windowTitle?.trim().toLowerCase()
  if (!normalizedWindow || !knownTitles?.length) {
    return false
  }
  for (const candidate of knownTitles) {
    const cleaned = candidate?.trim().toLowerCase()
    if (!cleaned || cleaned.length < 3) {
      continue
    }
    if (
      normalizedWindow === cleaned ||
      normalizedWindow.includes(cleaned) ||
      (normalizedWindow.length >= 4 && cleaned.includes(normalizedWindow))
    ) {
      return true
    }
  }
  return false
}

export interface GameWindowFocusOptions extends GameIdentity {
  knownTitles?: Array<string | null | undefined>
}

// kdotool/xdotool only report the active window, so remember which process the
// game's window belonged to when it last had focus.
let lastGameWindowPid: number | null = null

async function hyprlandHasGameWindow(game: GameIdentity): Promise<boolean> {
  const output = await runQuiet('hyprctl', ['clients', '-j'])
  if (!output) {
    return false
  }
  try {
    const clients = JSON.parse(output) as Array<{ pid?: unknown }>
    const pids = new Set(clients.map((client) => client.pid))
    for (const pid of pids) {
      if (
        typeof pid === 'number' &&
        pid > 0 &&
        (await pidBelongsToGame(pid, game))
      ) {
        return true
      }
    }
  } catch {
    // unexpected output: the game's window stays unknown
  }
  return false
}

/**
 * Decides whether the active window is the game. Only answers `false` when the
 * game's own window is known to be a different one; if the game can't be
 * identified the answer is `null`, so the timer isn't paused on a guess.
 */
async function isActiveWindowGame(
  active: { pid: number | null; title: string | null },
  options: GameWindowFocusOptions,
  hasGameWindow: () => Promise<boolean>
): Promise<boolean | null> {
  if (active.pid && (await pidBelongsToGame(active.pid, options))) {
    lastGameWindowPid = active.pid
    return true
  }
  if (await hasGameWindow()) {
    return false
  }
  return titleMatchesKnownTitles(active.title, options.knownTitles)
    ? true
    : null
}

async function getLinuxGameWindowFocused(
  options: GameWindowFocusOptions
): Promise<boolean | null> {
  if (cachedLinuxTool === 'none') {
    return null
  }

  const toolsToTry: LinuxWindowTool[] = cachedLinuxTool
    ? [cachedLinuxTool]
    : ['hyprctl', 'kdotool', 'xdotool']

  for (const tool of toolsToTry) {
    if (tool === 'hyprctl') {
      const output = await runQuiet('hyprctl', ['activewindow', '-j'])
      if (output) {
        try {
          const parsed = JSON.parse(output) as {
            pid?: unknown
            title?: unknown
          }
          cachedLinuxTool = 'hyprctl'
          const pid =
            typeof parsed.pid === 'number' &&
            Number.isInteger(parsed.pid) &&
            parsed.pid > 0
              ? parsed.pid
              : null
          const title =
            typeof parsed.title === 'string' ? parsed.title.trim() : ''
          // Empty JSON object `{}` on Hyprland means no window is focused.
          if (!pid && !title) {
            return false
          }
          return await isActiveWindowGame({ pid, title }, options, () =>
            hyprlandHasGameWindow(options)
          )
        } catch {
          // try next tool
        }
      }
    } else if (tool === 'kdotool' || tool === 'xdotool') {
      const pidOutput = await runQuiet(tool, [
        'getactivewindow',
        'getwindowpid'
      ])
      const titleOutput = await runQuiet(tool, [
        'getactivewindow',
        'getwindowname'
      ])
      if (pidOutput || titleOutput) {
        cachedLinuxTool = tool
        const pid = pidOutput ? Number.parseInt(pidOutput, 10) : NaN
        return isActiveWindowGame(
          { pid: pid > 0 ? pid : null, title: titleOutput },
          options,
          async () =>
            lastGameWindowPid !== null &&
            (await pidBelongsToGame(lastGameWindowPid, options))
        )
      }
    }
  }

  return null
}

const WINDOWS_FOREGROUND_INFO_SCRIPT = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Add-Type @"',
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'public static class HeroicFgWin {',
  '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
  '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);',
  '}',
  '"@',
  '$h = [HeroicFgWin]::GetForegroundWindow()',
  '[uint32]$p = 0',
  '[void][HeroicFgWin]::GetWindowThreadProcessId($h, [ref]$p)',
  '$path = ""',
  'if ($p -gt 0) { try { $path = (Get-Process -Id $p -ErrorAction Stop).Path } catch {} }',
  '$sb = New-Object System.Text.StringBuilder 512',
  '[void][HeroicFgWin]::GetWindowText($h, $sb, $sb.Capacity)',
  '$dir = $env:HEROIC_GAME_DIR',
  '$known = 0',
  // Only search for the game's window when it isn't the active one
  'if ($dir -and -not ($path -and $path.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase))) {',
  '  $g = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -and $_.Path.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1',
  '  if ($g) { $known = 1 }',
  '}',
  'Write-Output ("OK`t" + $path + "`t" + $known + "`t" + $sb.ToString())'
].join('\n')

function toWindowsDirPrefix(installDir: string): string {
  const dir = installDir.trim().replace(/\//g, '\\').replace(/\\+$/, '')
  return dir && `${dir}\\`
}

async function getWindowsGameWindowFocused(
  options: GameWindowFocusOptions
): Promise<boolean | null> {
  const installDir = options.installDir?.trim() || ''
  const output = await runQuiet(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      WINDOWS_FOREGROUND_INFO_SCRIPT
    ],
    5000,
    { ...process.env, HEROIC_GAME_DIR: toWindowsDirPrefix(installDir) }
  )
  // Active window's executable (empty if unreadable, e.g. it runs as
  // administrator), whether the game has a window elsewhere, and the title
  const [status, exePath, gameWindowKnown, ...title] = output?.split('\t') ?? []
  if (status !== 'OK') {
    return null
  }

  if (
    exePath &&
    installDir &&
    processBelongsToInstallDir(exePath, installDir)
  ) {
    return true
  }
  // Same rule as on Linux: only a known game window can be unfocused
  if (gameWindowKnown === '1') {
    return false
  }
  return titleMatchesKnownTitles(title.join('\t'), options.knownTitles)
    ? true
    : null
}

/**
 * Best-effort check for whether the currently focused desktop window belongs
 * to the running game (via install-directory PID/path match or title fallback).
 * Returns `null` when the platform/compositor cannot report foreground state,
 * so callers never falsely auto-pause on unsupported environments.
 */
export async function isGameWindowFocused(
  options: GameWindowFocusOptions
): Promise<boolean | null> {
  if (isLinux) {
    return getLinuxGameWindowFocused(options)
  }
  if (isWindows) {
    return getWindowsGameWindowFocused(options)
  }
  return null
}

/**
 * Best-effort reader for the window title of a running process whose executable
 * or command line lives inside `installDir`.
 * Returns null silently on unsupported environments/compositors.
 */
export async function getGameWindowTitle(
  installDir: string
): Promise<string | null> {
  if (!installDir.trim()) {
    return null
  }
  if (isLinux) {
    return getLinuxGameWindowTitle(installDir)
  }
  if (isWindows) {
    return getWindowsGameWindowTitle(installDir)
  }
  return null
}
