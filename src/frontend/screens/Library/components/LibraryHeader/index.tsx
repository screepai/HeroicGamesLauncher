import { memo, useContext, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ActionIcons from 'frontend/components/UI/ActionIcons'
import { GameInfo } from 'common/types'
import type { VndbGameMatch } from 'common/types/vndb'
import LibraryContext from '../../LibraryContext'
import Header from 'frontend/components/UI/Header'
import ConsoleModeButton from '../ConsoleModeButton'
import AddGameButton from '../AddGameButton'
import './index.css'
import { Button } from 'frontend/components/UI'
import useAppSetting from 'frontend/hooks/useAppSetting'
import VndbSyncButton from './VndbSyncButton'
import BulkGameOptionsDialog from './BulkGameOptionsDialog'
import BulkGameMigrationDialog from './BulkGameMigrationDialog'
import BulkShorekeeperSyncDialog from './BulkShorekeeperSyncDialog'
import OffloadDialog from './OffloadDialog'
import BulkUninstallDialog, {
  type BulkUninstallAction
} from './BulkUninstallDialog'
import {
  CheckCheck,
  CloudUpload,
  FolderOpen,
  CircleMinus,
  HardDriveUpload,
  SlidersHorizontal,
  Tags,
  Trash2,
  Upload,
  X
} from 'lucide-react'
import ShorekeeperUploadModal from 'frontend/components/UI/ShorekeeperUploadModal'

type Props = {
  list: GameInfo[]
  onVndbMatchesChange?: (matches: Record<string, VndbGameMatch>) => void
}

export default memo(function LibraryHeader({
  list,
  onVndbMatchesChange
}: Props) {
  const { t } = useTranslation()
  const enableVndbIntegration = useAppSetting('enableVndbIntegration', true)
  const shorekeeperEnabled = useAppSetting('shorekeeperEnabled', false)
  const [showShorekeeperUpload, setShowShorekeeperUpload] = useState(false)
  const [showOffload, setShowOffload] = useState(false)
  const {
    selectedGames,
    isSelectingGames,
    isGameSelected,
    selectAllGames,
    clearGameSelection,
    openSelectedGamesCategories
  } = useContext(LibraryContext)
  const [showBulkOptions, setShowBulkOptions] = useState(false)
  const [showBulkMigration, setShowBulkMigration] = useState(false)
  const [showBulkShorekeeperSync, setShowBulkShorekeeperSync] = useState(false)
  const [bulkUninstallAction, setBulkUninstallAction] =
    useState<BulkUninstallAction | null>(null)
  const allVisibleGamesSelected =
    list.length > 0 && list.every((game) => isGameSelected(game))
  const installedGames = selectedGames.filter((game) => game.is_installed)
  const canUninstallInHeroic = installedGames.some(
    (game) => !game.install.is_dlc
  )

  return (
    <div className="libraryHeader" data-tour="library-header">
      <div className="libraryToolbar">
        <Header />
        <ActionIcons data-tour="library-actions" />
        <div
          className="libraryToolbar__actions"
          data-tour="library-section-actions"
        >
          {shorekeeperEnabled && (
            <Button
              className="libraryToolbar__shorekeeperAction"
              variant="secondary"
              icon={<Upload size={16} />}
              onClick={() => setShowShorekeeperUpload(true)}
              title={t(
                'shorekeeper.upload.buttonHint',
                'Upload a visual novel archive to Shorekeeper'
              )}
            >
              {t('shorekeeper.upload.button', 'Upload to NAS')}
            </Button>
          )}
          {shorekeeperEnabled && (
            <Button
              className="libraryToolbar__shorekeeperAction"
              variant="secondary"
              icon={<HardDriveUpload size={16} />}
              onClick={() => setShowOffload(true)}
              title={t(
                'shorekeeper.offload.buttonHint',
                'Move finished visual novels to Shorekeeper to free disk space'
              )}
            >
              {t('shorekeeper.offload.button', 'Free up space')}
            </Button>
          )}
          <ConsoleModeButton data-tour="library-console-mode" />
          <AddGameButton data-tour="library-add-game" />
        </div>
      </div>
      {showShorekeeperUpload && (
        <ShorekeeperUploadModal
          onClose={() => setShowShorekeeperUpload(false)}
        />
      )}
      {showOffload && <OffloadDialog onClose={() => setShowOffload(false)} />}
      {isSelectingGames && (
        <div className="libraryHeaderActions">
          <div className="libraryBulkSelection">
            <strong>
              {t('library.bulk-selected', '{{count}} selected', {
                count: selectedGames.length
              })}
            </strong>
            <Button
              size="sm"
              variant="secondary"
              icon={
                allVisibleGamesSelected ? (
                  <X size={16} />
                ) : (
                  <CheckCheck size={16} />
                )
              }
              onClick={() =>
                allVisibleGamesSelected
                  ? clearGameSelection()
                  : selectAllGames(list)
              }
            >
              {allVisibleGamesSelected
                ? t('library.unselect-all', 'Unselect All')
                : t('library.select-all', 'Select All')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<Tags size={16} />}
              onClick={openSelectedGamesCategories}
            >
              {t('submenu.categories', 'Categories')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<SlidersHorizontal size={16} />}
              onClick={() => setShowBulkOptions(true)}
            >
              {t('library.bulk-options.button', 'Options')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<FolderOpen size={16} />}
              onClick={() => setShowBulkMigration(true)}
            >
              {t('library.migration.button', 'Migrate')}
            </Button>
            {shorekeeperEnabled && (
              <Button
                size="sm"
                variant="secondary"
                icon={<CloudUpload size={16} />}
                onClick={() => setShowBulkShorekeeperSync(true)}
              >
                {t('shorekeeper.bulk.button', 'Sync to Shorekeeper')}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              icon={<CircleMinus size={16} />}
              onClick={() => setBulkUninstallAction('heroicOnly')}
              disabled={!canUninstallInHeroic}
            >
              {t('gamepage:box.uninstall.heroicOnly', 'Uninstall in Heroic')}
            </Button>
            <Button
              size="sm"
              variant="dangerSubtle"
              icon={<Trash2 size={16} />}
              onClick={() => setBulkUninstallAction('entirely')}
              disabled={installedGames.length === 0}
            >
              {t('gamepage:box.uninstall.entirely', 'Uninstall entirely')}
            </Button>
            {enableVndbIntegration && (
              <VndbSyncButton
                size="sm"
                list={selectedGames}
                onMatchesChange={onVndbMatchesChange}
              />
            )}
            <Button
              size="sm"
              variant="ghost"
              icon={<X size={16} />}
              onClick={clearGameSelection}
              title={t('button.cancel', 'Cancel')}
            >
              {t('button.cancel', 'Cancel')}
            </Button>
            {showBulkOptions && (
              <BulkGameOptionsDialog
                games={selectedGames}
                onClose={() => setShowBulkOptions(false)}
              />
            )}
            {showBulkMigration && (
              <BulkGameMigrationDialog
                games={selectedGames}
                onClose={() => setShowBulkMigration(false)}
              />
            )}
            {showBulkShorekeeperSync && (
              <BulkShorekeeperSyncDialog
                games={selectedGames}
                onClose={() => setShowBulkShorekeeperSync(false)}
              />
            )}
            {bulkUninstallAction && (
              <BulkUninstallDialog
                action={bulkUninstallAction}
                games={selectedGames}
                onClose={() => setBulkUninstallAction(null)}
                onComplete={() => {
                  setBulkUninstallAction(null)
                  clearGameSelection()
                }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  )
})
