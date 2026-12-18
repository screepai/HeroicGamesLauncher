import * as Misc from './misc'
import * as Helpers from './helpers'
import * as Library from './library'
import * as Menu from './menu'
import * as Settings from './settings'
import * as Wine from './wine'
import * as DownloadManager from './downloadmanager'
import * as Zoom from './zoom'
import * as Vndb from './vndb'
import * as ReadingLog from './readingLog'
import * as Screenshots from './screenshots'
import * as Shorekeeper from './shorekeeper'
import * as VnCompatibility from './vnCompatibility'
import * as VnEngine from './vnEngine'
import * as Walkthrough from './walkthrough'
import * as GameFiles from './gameFiles'
import * as GameRuntime from './gameRuntime'
import * as LocaleEmulator from './localeEmulator'
import * as ImportExport from './importExport'
import * as Steam from './steam'
import * as ShareImage from './shareImage'

export default {
  ...Misc,
  ...Helpers,
  ...Library,
  ...Menu,
  ...Settings,
  ...Wine,
  ...DownloadManager,
  ...Zoom,
  ...Vndb,
  ...ReadingLog,
  ...Screenshots,
  ...Shorekeeper,
  ...VnCompatibility,
  ...VnEngine,
  ...GameFiles,
  ...GameRuntime,
  ...LocaleEmulator,
  ...Walkthrough,
  ...ImportExport,
  ...Steam,
  ...ShareImage
}
