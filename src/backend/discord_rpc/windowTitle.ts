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

  const isWindowsDir = /^[a-zA-Z]:[\\/]/.test(trimmedDir)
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

async function pidBelongsToInstallDir(
  pid: number,
  installDir: string
): Promise<boolean> {
  try {
    const cmdline = await readFile(`/proc/${pid}/cmdline`, 'utf8')
    if (processBelongsToInstallDir(cmdline, installDir)) {
      return true
    }
  } catch {
    // unreadable /proc entry
  }

  try {
    const exePath = await readlink(`/proc/${pid}/exe`)
    if (processBelongsToInstallDir(exePath, installDir)) {
      return true
    }
  } catch {
    // unreadable /proc entry
  }

  return false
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
              if (await pidBelongsToInstallDir(pid, installDir)) {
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
          if (await pidBelongsToInstallDir(pid, installDir)) {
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
  const normalizedDir = installDir
    .trim()
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
  if (!normalizedDir) {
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
      HEROIC_RPC_GAME_DIR: `${normalizedDir}\\`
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
