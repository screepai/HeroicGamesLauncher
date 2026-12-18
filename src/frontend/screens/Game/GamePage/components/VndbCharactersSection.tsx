import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Eye, EyeOff, Users } from 'lucide-react'
import type { VndbCharacter, VndbCharacterRole } from 'common/types/vndb'
import { Badge, Button, Icon, Panel } from 'frontend/components/UI'
import Skeleton from 'frontend/components/UI/Skeleton'
import { useLongWait } from 'frontend/helpers/useLongWait'
import './VndbCharactersSection.css'

interface Props {
  vnId?: string | null
}

function formatBirthday(birthday?: [number, number] | null): string | null {
  if (!birthday) return null
  const [month, day] = birthday
  if (!month || !day) return null
  const date = new Date(2000, month - 1, day)
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export default function VndbCharactersSection({ vnId }: Props) {
  const { t } = useTranslation('gamepage')
  const [characters, setCharacters] = useState<VndbCharacter[]>([])
  // Starts loading when there is an id, so the panel never pops in late
  const [loading, setLoading] = useState(Boolean(vnId))
  const [attempt, setAttempt] = useState(0)
  const slow = useLongWait(loading, attempt)
  const [error, setError] = useState<string | null>(null)
  const [showSpoilers, setShowSpoilers] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [revealedNsfw, setRevealedNsfw] = useState<Record<string, boolean>>({})
  const [roleFilter, setRoleFilter] = useState<'all' | 'main' | 'side'>('all')

  useEffect(() => {
    if (!vnId) {
      setCharacters([])
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    void window.api.vndb
      .getCharacters({ vnId })
      .then((res) => {
        if (cancelled) return
        setCharacters(res.characters)
        setError(res.error ?? null)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [vnId, attempt])

  const spoilerCount = useMemo(
    () => characters.filter((c) => c.spoiler > 0).length,
    [characters]
  )

  const visibleCharacters = useMemo(() => {
    return characters.filter((c) => {
      if (!showSpoilers && c.spoiler > 0) return false
      if (roleFilter === 'main') {
        return c.role === 'main' || c.role === 'primary'
      }
      if (roleFilter === 'side') {
        return c.role === 'side' || c.role === 'appears'
      }
      return true
    })
  }, [characters, showSpoilers, roleFilter])

  const roleLabels: Record<VndbCharacterRole, string> = {
    main: t('vndb.characters.role.main', 'Protagonist'),
    primary: t('vndb.characters.role.primary', 'Main'),
    side: t('vndb.characters.role.side', 'Side'),
    appears: t('vndb.characters.role.appears', 'Appears')
  }

  const spoilerToken = t('vndb.characters.spoilerHidden', '[spoiler hidden]')

  if (!vnId || (!loading && !error && characters.length === 0)) {
    return null
  }

  return (
    <Panel className="vndbCharactersSection">
      <div className="vndbCharactersSection__header">
        <div className="vndbCharactersSection__titleRow">
          <Icon glyph={Users} size="sm" />
          <h3>
            {t('vndb.characters.title', 'Characters')}
            {characters.length > 0 && (
              <span className="vndbCharactersSection__count">
                ({visibleCharacters.length})
              </span>
            )}
          </h3>
        </div>
        <div className="vndbCharactersSection__controls">
          <div
            className="vndbCharactersSection__filters"
            role="group"
            aria-label={t('vndb.characters.filterLabel', 'Filter by role')}
          >
            {(['all', 'main', 'side'] as const).map((filter) => (
              <Button
                key={filter}
                size="sm"
                variant={roleFilter === filter ? 'primary' : 'ghost'}
                aria-pressed={roleFilter === filter}
                onClick={() => setRoleFilter(filter)}
              >
                {filter === 'all'
                  ? t('vndb.characters.filterAll', 'All')
                  : filter === 'main'
                    ? t('vndb.characters.filterMain', 'Main cast')
                    : t('vndb.characters.filterSide', 'Supporting')}
              </Button>
            ))}
          </div>
          {spoilerCount > 0 && (
            <Button
              size="sm"
              variant="secondary"
              icon={showSpoilers ? <EyeOff size={14} /> : <Eye size={14} />}
              onClick={() => setShowSpoilers((prev) => !prev)}
            >
              {showSpoilers
                ? t('vndb.characters.hideSpoilers', 'Hide spoilers')
                : t(
                    'vndb.characters.showSpoilers',
                    'Show spoiler characters ({{count}})',
                    { count: spoilerCount }
                  )}
            </Button>
          )}
        </div>
      </div>

      {loading && (
        <div role="status" aria-busy="true">
          <div className="vndbCharactersSection__grid" aria-hidden="true">
            {Array.from({ length: 4 }, (_, index) => (
              <div
                key={index}
                className="vndbCharacterCard vndbCharacterCard--skeleton"
              >
                <Skeleton width="72px" height="96px" radius="6px" />
                <div className="vndbCharacterCard__skeletonBody">
                  <Skeleton width="60%" height="1.1em" />
                  <Skeleton width="40%" height="0.9em" />
                </div>
              </div>
            ))}
          </div>
          <p className="vndbCharactersSection__status vndbCharactersSection__statusRow">
            {slow
              ? t(
                  'vndb.characters.loadingSlow',
                  'VNDB is taking longer than usual to answer.'
                )
              : t('vndb.characters.loading', 'Loading characters from VNDB…')}
            {slow && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setAttempt((n) => n + 1)}
              >
                {t('vndb.characters.retry', 'Retry')}
              </Button>
            )}
          </p>
        </div>
      )}
      {error && (
        <p className="vndbCharactersSection__status vndbCharactersSection__status--error">
          {error}
        </p>
      )}

      {!loading && visibleCharacters.length > 0 && (
        <div className="vndbCharactersSection__grid">
          {visibleCharacters.map((char) => {
            const isExpanded = expandedId === char.id
            const isNsfwBlurred = char.imageNsfw && !revealedNsfw[char.id]
            const birthday = formatBirthday(char.birthday)
            const traits = [
              birthday
                ? `${t('vndb.characters.birthday', 'B-day')}: ${birthday}`
                : null,
              char.height
                ? t('vndb.characters.heightCm', '{{height}} cm', {
                    height: char.height
                  })
                : null,
              char.bloodType
                ? t('vndb.characters.bloodType', 'Type {{type}}', {
                    type: char.bloodType.toUpperCase()
                  })
                : null
            ].filter(Boolean)

            return (
              <article key={char.id} className="vndbCharacterCard">
                {(() => {
                  const portraitContent = (
                    <>
                      {char.imageUrl ? (
                        <img
                          src={char.imageUrl}
                          alt={isNsfwBlurred ? '' : char.name}
                          loading="lazy"
                        />
                      ) : (
                        <div className="vndbCharacterCard__placeholder">
                          {char.name.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      {isNsfwBlurred && (
                        <span className="vndbCharacterCard__nsfwBadge">
                          {t('vndb.characters.nsfw', 'NSFW')}
                        </span>
                      )}
                    </>
                  )
                  return isNsfwBlurred ? (
                    <button
                      type="button"
                      className="vndbCharacterCard__portrait vndbCharacterCard__portrait--button is-nsfw"
                      aria-label={t(
                        'vndb.characters.revealNsfw',
                        'Reveal NSFW portrait of {{name}}',
                        { name: char.name }
                      )}
                      title={t(
                        'vndb.characters.clickReveal',
                        'Click to reveal NSFW portrait'
                      )}
                      onClick={() =>
                        setRevealedNsfw((prev) => ({
                          ...prev,
                          [char.id]: true
                        }))
                      }
                    >
                      {portraitContent}
                    </button>
                  ) : (
                    <div className="vndbCharacterCard__portrait">
                      {portraitContent}
                    </div>
                  )
                })()}
                <div className="vndbCharacterCard__body">
                  <div className="vndbCharacterCard__nameRow">
                    <button
                      type="button"
                      className="vndbCharacterCard__nameLink"
                      onClick={() =>
                        window.api.openExternalUrl(
                          `https://vndb.org/${char.id}`
                        )
                      }
                    >
                      {char.name}
                    </button>
                    <Badge
                      variant={
                        char.role === 'main' || char.role === 'primary'
                          ? 'accent'
                          : 'neutral'
                      }
                    >
                      {roleLabels[char.role]}
                    </Badge>
                    {char.spoiler > 0 && (
                      <Badge variant="warning">
                        {t('vndb.characters.spoiler', 'Spoiler')}
                      </Badge>
                    )}
                  </div>
                  {char.original && (
                    <div className="vndbCharacterCard__original">
                      {char.original}
                    </div>
                  )}
                  {traits.length > 0 && (
                    <div className="vndbCharacterCard__traits">
                      {traits.join(' • ')}
                    </div>
                  )}
                  {char.description && (
                    <>
                      <p
                        className={`vndbCharacterCard__desc ${isExpanded ? 'is-expanded' : ''}`}
                      >
                        {char.description.replaceAll(
                          '[spoiler hidden]',
                          spoilerToken
                        )}
                      </p>
                      {char.description.length > 140 && (
                        <button
                          type="button"
                          className="vndbCharacterCard__moreBtn"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedId(isExpanded ? null : char.id)
                          }
                        >
                          {isExpanded
                            ? t('vndb.characters.showLess', 'Show less')
                            : t('vndb.characters.readMore', 'Read more')}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </Panel>
  )
}
