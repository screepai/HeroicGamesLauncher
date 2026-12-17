import { app } from 'electron'

import { addHandler } from 'backend/ipc'
import type { Runner } from 'common/types'
import { getVnCompatibility } from '.'
import {
  hasJapaneseFonts,
  installJapaneseFonts,
  installSpecialCodecs,
  stopSpecialCodecsInstall
} from './codecs'
import { createDedicatedPrefix, getManagedPrefixMetadata } from './prefixes'

addHandler('vnCompatibility.get', (_event, args) =>
  getVnCompatibility(args.titles, args.engine)
)

addHandler('vnCompatibility.installCodecs', (_event, args) =>
  installSpecialCodecs(args)
)

// Do not leave the codec helper (and wine) running after the app quits
app.on('before-quit', stopSpecialCodecsInstall)

addHandler(
  'vnCompatibility.getInstalledCodecs',
  async (_event, winePrefix: string) =>
    winePrefix
      ? (getManagedPrefixMetadata(winePrefix)?.installedSpecialCodecs ?? [])
      : []
)

addHandler('vnCompatibility.createDedicatedPrefix', (_event, args) =>
  createDedicatedPrefix(args)
)

addHandler(
  'vnCompatibility.installJapaneseFonts',
  (_event, args: { appName: string; runner: Runner }) =>
    installJapaneseFonts(args)
)

addHandler(
  'vnCompatibility.hasJapaneseFonts',
  async (_event, winePrefix: string) => hasJapaneseFonts(winePrefix)
)
