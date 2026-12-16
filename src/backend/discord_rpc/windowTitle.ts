import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isLinux, isWindows } from 'backend/constants/environment'

const execFileAsync = promisify(execFile)

type LinuxWindowTool = 'kdotool' | 'hyprctl' | 'xdotool' | 'none'

let cachedLinuxTool: LinuxWindowTool | null = null

async function runQuiet(
  command: string,
  args: string[],
  timeout = 1500
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout,
      windowsHide: true
    })
    const trimmed = stdout.trim()
    return trimmed || null
  } catch {
    return null
  }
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
