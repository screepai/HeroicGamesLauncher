import { dialog } from 'electron'
import i18next from 'i18next'
import type { GameInfo } from 'common/types'
import {
  claimSaves,
  resolveSaveConflict,
  type SaveConflict
} from './smartDriveSaves'

// Cancel is always the default, also when the dialog is closed.
async function ask(title: string, message: string, ...choices: string[]) {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title,
    message: title,
    detail: message,
    buttons: [i18next.t('box.cancel', 'Cancel'), ...choices],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  return response
}

function describeConflict({ files, owner }: SaveConflict) {
  const newest = (side: 'pc' | 'nas') => {
    const times = Object.values(files).map((file) => file[side]?.mtime ?? 0)
    const latest = Math.max(0, ...times)
    return latest
      ? new Date(latest * 1000).toLocaleString(i18next.language, {
          dateStyle: 'medium',
          timeStyle: 'short'
        })
      : '–'
  }
  const names = Object.keys(files).map((name) =>
    name.split('/').slice(1).join('/')
  )
  const more = names.length > 4 ? ', …' : ''
  return i18next.t('box.smartDrive.conflictDetail', {
    defaultValue:
      'This PC: last saved {{pc}}\nNAS: last saved {{nas}} {{device}}\nFiles: {{files}}\n\nThese times come from each PC’s own clock. Heroic keeps a copy of both versions on this PC, whichever you choose.',
    pc: newest('pc'),
    nas: newest('nas'),
    device: owner?.device ? `(${owner.device})` : '',
    files: names.slice(0, 4).join(', ') + more
  })
}

/**
 * Makes sure this PC may save the game, and asks when that is not certain.
 * Resolves false when the user cancels the launch.
 */
export async function claimSavesOrAsk(gameInfo: GameInfo): Promise<boolean> {
  const { app_name, title } = gameInfo
  const options: Parameters<typeof claimSaves>[1] = {}
  for (;;) {
    const claim = await claimSaves(gameInfo, options)
    switch (claim.state) {
      case 'ready':
        return true
      case 'owned': {
        const device =
          claim.owner.device ||
          i18next.t('box.smartDrive.otherPc', 'Another PC')
        const choice = await ask(
          i18next.t('box.smartDrive.ownedTitle', {
            defaultValue: '{{device}} may have newer saves of {{title}}',
            device,
            title
          }),
          i18next.t('box.smartDrive.ownedDetail', {
            defaultValue:
              'The game is still open there, or its last saves have not reached the NAS. Close it there with Heroic running and the NAS connected, then try again.\n\nIf you play now, you start from the saves on the NAS. Heroic will ask you which version to keep if both PCs saved.',
            device
          }),
          i18next.t('box.smartDrive.playAnyway', 'Play anyway')
        )
        if (choice !== 1) return false
        options.takeOver = claim.owner.session
        break
      }
      case 'conflict': {
        const choice = await ask(
          i18next.t('box.smartDrive.conflictTitle', {
            defaultValue:
              'This PC and the NAS have different saves of {{title}}',
            title
          }),
          describeConflict(claim.conflict),
          i18next.t('box.smartDrive.useNas', 'Use the NAS saves'),
          i18next.t('box.smartDrive.usePc', 'Use this PC’s saves')
        )
        if (choice !== 1 && choice !== 2) return false
        if (
          !(await resolveSaveConflict(
            app_name,
            choice === 1 ? 'nas' : 'pc',
            claim.conflict
          ))
        )
          await ask(
            i18next.t(
              'box.smartDrive.unresolvedTitle',
              'The saves were not changed'
            ),
            i18next.t(
              'box.smartDrive.unresolvedDetail',
              'Heroic could not copy both versions first, or one of them just changed. Check that the NAS is connected, then press Play again.'
            )
          )
        break
      }
      case 'offline': {
        const choice = await ask(
          i18next.t('box.smartDrive.offlineTitle', 'The NAS cannot be reached'),
          i18next.t(
            'box.smartDrive.offlineDetail',
            'Another PC may have newer saves. If you play now, new saves stay on this PC until the NAS is back. Heroic then compares them and asks you if they differ. Files that are not on this PC yet cannot be loaded.'
          ),
          i18next.t('box.smartDrive.playOffline', 'Play offline')
        )
        if (choice !== 1) return false
        options.offline = true
        break
      }
      case 'blocked': {
        const choice = await ask(
          i18next.t(
            'box.smartDrive.title',
            'Your latest saves may not be on the NAS'
          ),
          i18next.t(
            'box.smartDrive.detail',
            'Heroic cannot check the saves this PC still holds for the game. Start the smart NAS drive, then try again.\n\nIf you play now, you start from the saves on the NAS, which may be older. Saves still held here are not lost: Heroic compares them once the drive is back.'
          ),
          i18next.t('box.smartDrive.useNas', 'Use the NAS saves')
        )
        if (choice !== 1) return false
        options.aside = true
      }
    }
  }
}
