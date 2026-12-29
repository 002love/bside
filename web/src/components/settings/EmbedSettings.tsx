import { useState, type ReactNode } from 'react';
import { CoverArt } from '@/components/CoverArt';
import { CopyButton } from '@/components/settings/CopyButton';
import {
  DiscordControls,
  DiscordPicture,
  DiscordStage,
  useDiscordSettings,
  type UseDiscordSettingsResult,
} from '@/components/settings/DiscordRow';
import { AddressLine, Pick } from '@/components/settings/fields';
import {
  SettingsGroup,
  SettingsHint,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { SettingsScene } from '@/components/settings/SettingsScene';
import { useSettingsSave } from '@/components/settings/shared';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented';
import { usePlayerState } from '@/headless';
import { useEmbedSettings } from '@/hooks/useEmbedSettings';
import { WHO_CAN_OPEN, reachOf } from '@/lib/addresses';
import {
  cardRoot,
  cardServer,
  serveCard,
  servedAt,
  sharedAlong,
  type CardServer,
} from '@/lib/cardSharing';
import {
  PREVIEW_ROOT,
  buildEmbedUrl,
  buildReadmeSnippet,
  hasCompactChoice,
  hasLayoutChoice,
  type EmbedSnippetOptions,
} from '@/lib/embedsApi';
import { useCoverAccent } from '@/lib/extractColor';
import { bsideOrigin } from '@/lib/server';
import { cn, formatRelativeTime } from '@/lib/utils';
import type { AccountProfile } from '@/types/api';
import {
  EMBED_STYLE_OPTIONS,
  STATS_DAY_OPTIONS,
  STATS_METRIC_OPTIONS,
  type EmbedKind,
  type EmbedSettingsPatch,
  type EmbedSettingsResponse,
  type EmbedStatsLayout,
  type EmbedStatsMetric,
  type EmbedStyle,
  type EmbedTheme,
} from '@/types/embeds';

const TITLE = 'Share';

type ShareKind = EmbedKind | 'discord';

const EMBED_KINDS = [
  { kind: 'now-playing', label: 'Now playing' },
  { kind: 'stats', label: 'Stats' },
  { kind: 'overlay', label: 'OBS overlay' },
] as const satisfies readonly { kind: ShareKind; label: string }[];

const DISCORD_KIND = { kind: 'discord', label: 'Discord' } as const;

const THEME_OPTIONS = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
] as const;

export function EmbedSettings({
  profile,
  onOpenLinks,
}: {
  profile: AccountProfile | null;
  /** To where the addresses are entered. */
  onOpenLinks: () => void;
}) {
  const { data, error, update } = useEmbedSettings(true);
  const discord = useDiscordSettings();

  if (!data) {
    return (
      <SettingsScene
        title={TITLE}
        lead={
          error && (
            <SettingsHint tone="danger">
              Couldn&apos;t load these settings. {error.message}
            </SettingsHint>
          )
        }
        stage={null}
      >
        {null}
      </SettingsScene>
    );
  }
  return (
    <LoadedSettings
      data={data}
      discord={discord}
      problem={error?.message ?? null}
      update={update}
      owner={profile?.display_name || profile?.username || 'you'}
      onOpenLinks={onOpenLinks}
    />
  );
}

function LoadedSettings({
  data,
  discord,
  problem,
  update,
  owner,
  onOpenLinks,
}: {
  data: EmbedSettingsResponse;
  discord: UseDiscordSettingsResult;
  problem: string | null;
  update: (patch: EmbedSettingsPatch) => Promise<boolean>;
  owner: string;
  onOpenLinks: () => void;
}) {
  const { track } = useSettingsSave();
  const player = usePlayerState();
  const { settings, relay, default_relay_url: defaultRelay } = data;

  const [kind, setKind] = useState<ShareKind>('now-playing');
  const [style, setStyle] = useState<EmbedStyle>('native');
  const [compact, setCompact] = useState(false);
  const [metric, setMetric] = useState<EmbedStatsMetric>('plays');
  const [layout, setLayout] = useState<EmbedStatsLayout>('calendar');
  const [alignRight, setAlignRight] = useState(false);
  const [hideIdle, setHideIdle] = useState(false);
  // README cards follow each reader's theme, so this one is only for looking.
  const [readerTheme, setReaderTheme] = useState<EmbedTheme>('dark');

  const hasDiscord = discord.settings !== null;
  const activeKind: ShareKind = kind === 'discord' && !hasDiscord ? 'now-playing' : kind;

  if (activeKind === 'discord' && discord.settings) {
    return (
      <SettingsScene
        title={TITLE}
        lead={
          <KindPicker
            kind={activeKind}
            days={settings.default_stats_days}
            trackUri={player.track?.uri}
            hasDiscord={hasDiscord}
            onPick={setKind}
          />
        }
        stage={<DiscordStage settings={discord.settings} />}
      >
        <DiscordControls
          settings={discord.settings}
          busy={discord.busy}
          change={discord.change}
        />
      </SettingsScene>
    );
  }

  const embedKind: EmbedKind = activeKind === 'discord' ? 'now-playing' : activeKind;
  const save = (patch: EmbedSettingsPatch) => track(update(patch));
  const server = cardServer(settings, embedKind);
  const alongWith = sharedAlong(settings, embedKind);
  const isOverlay = embedKind === 'overlay';

  const options: EmbedSnippetOptions = {
    kind: embedKind,
    style,
    theme: isOverlay ? settings.default_theme : readerTheme,
    compact,
    days: settings.default_stats_days,
    metric,
    layout,
    alignRight,
    hideIdle,
  };
  const ownAddress = settings.public_base_url;
  const ownReach = ownAddress ? reachOf(ownAddress) : null;
  const publicRoot = cardRoot(settings, embedKind, relay.card_base_url, bsideOrigin());

  const relayAddress = settings.relay_url ?? defaultRelay;
  const hasRelay = relayAddress !== null;
  const servers: SegmentedOption<CardServer>[] = [
    { value: 'nobody', label: 'Nobody' },
    ...(hasRelay
      ? [{ value: 'relay' as const, label: settings.relay_url ? 'Your relay' : 'bside relay' }]
      : []),
    { value: 'computer', label: 'Own address' },
  ];

  return (
    <SettingsScene
      title={TITLE}
      lead={
        <KindPicker
          kind={activeKind}
          days={options.days}
          trackUri={player.track?.uri}
          hasDiscord={hasDiscord}
          onPick={setKind}
        />
      }
      stage={
        <CardStage
          options={options}
          owner={owner}
          version={`${player.track?.uri}-${player.isPlaying}`}
          onThemeChange={setReaderTheme}
        />
      }
    >
      <SettingsGroup>
        {!isOverlay && (
          <Pick
            label="Look"
            value={style}
            options={EMBED_STYLE_OPTIONS.map((o) => ({ value: o.style, label: o.label }))}
            onChange={setStyle}
          />
        )}
        {isOverlay && (
          <Pick
            label="Theme"
            value={settings.default_theme}
            options={THEME_OPTIONS}
            onChange={(default_theme) => save({ default_theme })}
          />
        )}
        {hasCompactChoice(options) && (
          <Pick
            label="Size"
            value={compact ? 'compact' : 'standard'}
            options={[
              { value: 'standard', label: 'Standard' },
              { value: 'compact', label: 'Compact' },
            ]}
            onChange={(size) => setCompact(size === 'compact')}
          />
        )}
        {embedKind === 'stats' && (
          <>
            <Pick
              label="Count"
              value={metric}
              options={STATS_METRIC_OPTIONS.map((o) => ({ value: o.metric, label: o.label }))}
              onChange={setMetric}
            />
            <Pick
              label="Last"
              value={settings.default_stats_days}
              options={STATS_DAY_OPTIONS.map((o) => ({ value: o.days, label: o.label }))}
              onChange={(default_stats_days) => save({ default_stats_days })}
            />
          </>
        )}
        {hasLayoutChoice(options) && (
          <Pick
            label="Days as"
            value={layout}
            options={[
              { value: 'calendar', label: 'Calendar' },
              { value: 'bars', label: 'Bars' },
            ]}
            onChange={setLayout}
          />
        )}
        {isOverlay ? (
          <>
            <Pick
              label="Side"
              value={alignRight ? 'right' : 'left'}
              options={[
                { value: 'left', label: 'Left' },
                { value: 'right', label: 'Right' },
              ]}
              onChange={(side) => setAlignRight(side === 'right')}
            />
            <Pick
              label="Nothing playing"
              value={hideIdle ? 'hide' : 'show'}
              options={[
                { value: 'show', label: 'Stay' },
                { value: 'hide', label: 'Hide' },
              ]}
              onChange={(idle) => setHideIdle(idle === 'hide')}
            />
            <SettingsSwitchRow
              label="Let OBS load it"
              checked={server === 'computer'}
              onCheckedChange={(on) =>
                save(serveCard(settings, embedKind, on ? 'computer' : 'nobody'))
              }
            >
              {server === 'computer' && (
                <AddressLine
                  address={servedAt(settings, embedKind, bsideOrigin())}
                  onChange={onOpenLinks}
                />
              )}
            </SettingsSwitchRow>
          </>
        ) : (
          <Pick
            label="Served by"
            value={server}
            options={servers}
            onChange={(next) => save(serveCard(settings, embedKind, next))}
          >
            {server !== 'nobody' && (
              <AddressLine
                address={server === 'relay' ? relayAddress : ownAddress}
                onChange={onOpenLinks}
              />
            )}
          </Pick>
        )}
      </SettingsGroup>

      <div className="mt-4">
        {isOverlay ? (
          <SettingsHint>Add it to OBS as a browser source, 420 × 120.</SettingsHint>
        ) : server === 'relay' && relay.error ? (
          <SettingsHint tone="warning">{relay.error}</SettingsHint>
        ) : server === 'computer' && ownReach && ownReach !== 'internet' ? (
          <SettingsHint tone="warning">
            {ownReach === 'tailnet'
              ? 'GitHub can only open this address while Funnel is on.'
              : `GitHub can’t open this address. ${WHO_CAN_OPEN[ownReach]}`}
          </SettingsHint>
        ) : (
          <SettingsHint>
            {server === 'nobody' && 'Only you can see it so far. '}
            {server === 'relay' &&
              `The relay gets your current song and your totals, never your friends. ${
                !relay.card_base_url
                  ? 'Connecting to it now.'
                  : relay.last_update_ms
                    ? `Last sent ${formatRelativeTime(relay.last_update_ms).toLowerCase()}.`
                    : 'It waits for your Spotify account.'
              } `}
            {server === 'computer' &&
              (ownReach === 'internet'
                ? 'This opens only the cards to everyone, not your bside. '
                : `GitHub needs an address that opens from the internet. ${
                    hasRelay ? 'If you have none, let the relay do it. ' : ''
                  }`)}
            {alongWith &&
              `The ${alongWith === 'stats' ? 'Stats' : 'Now playing'} card is always served the same way.`}
          </SettingsHint>
        )}
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-4">
        <CopyButton
          key={embedKind}
          label={isOverlay ? 'Copy address for OBS' : 'Copy for README'}
          text={publicRoot === null ? null : buildReadmeSnippet(publicRoot, options)}
        />
        {!isOverlay && (
          <CopyButton
            key={`${embedKind}-image`}
            look="link"
            label="Copy image address"
            text={publicRoot === null ? null : buildEmbedUrl(publicRoot, options)}
          />
        )}
      </div>
      {problem && (
        <SettingsHint tone="danger" className="mt-4">
          {problem}
        </SettingsHint>
      )}
    </SettingsScene>
  );
}

function KindPicker({
  kind,
  days,
  trackUri,
  hasDiscord,
  onPick,
}: {
  kind: ShareKind;
  days: number;
  trackUri: string | undefined;
  hasDiscord: boolean;
  onPick: (kind: ShareKind) => void;
}) {
  const thumbnail = (of: EmbedKind) =>
    `${buildEmbedUrl(PREVIEW_ROOT, { kind: of, theme: 'dark', compact: false, days })}&_r=${trackUri}`;
  const kinds = hasDiscord ? [...EMBED_KINDS, DISCORD_KIND] : EMBED_KINDS;
  return (
    <SegmentedPictures
      value={kind}
      kinds={kinds}
      onChange={onPick}
      pictures={{
        'now-playing': <CardPicture src={thumbnail('now-playing')} />,
        stats: <CardPicture src={thumbnail('stats')} />,
        overlay: <OverlayPicture />,
        discord: <DiscordPicture />,
      }}
    />
  );
}

function CardPicture({ src }: { src: string }) {
  return <img src={src} alt="" className="h-full w-full object-contain" />;
}

/** Drawn here, because each real overlay keeps a connection of its own open. */
function OverlayPicture() {
  const { track } = usePlayerState();
  const palette = useCoverAccent(track?.cover_url, track?.uri);
  return (
    <span className="flex w-full items-center gap-1.5 rounded-[4px] bg-black/60 p-1.5 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]">
      <CoverArt src={track?.cover_url ?? null} alt="" className="h-6 w-6 shrink-0 rounded-[2px]" />
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="h-[3px] w-3/5 rounded-full bg-white/85" />
        <span className="h-[3px] w-2/5 rounded-full bg-white/40" />
        <span className="h-[2px] w-full rounded-full" style={{ backgroundColor: palette.accent }} />
      </span>
    </span>
  );
}

function SegmentedPictures({
  value,
  kinds,
  pictures,
  onChange,
}: {
  value: ShareKind;
  kinds: readonly { kind: ShareKind; label: string }[];
  pictures: Record<ShareKind, ReactNode>;
  onChange: (kind: ShareKind) => void;
}) {
  return (
    <div
      role="group"
      aria-label="What to share"
      className={cn(
        'mb-4 grid gap-2.5',
        kinds.length > 3 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3',
      )}
    >
      {kinds.map(({ kind, label }) => {
        const active = kind === value;
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(kind)}
            className={cn(
              'tactile-press flex min-w-0 cursor-pointer flex-col gap-2 rounded-[10px] bg-[#0d1117] p-2.5 text-[14px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)]',
              active
                ? 'text-white shadow-[inset_0_0_0_2px_#fff]'
                : 'text-[var(--ink-secondary)] hover:text-white',
            )}
          >
            <span className="flex h-[52px] w-full items-center">{pictures[kind]}</span>
            <span className="truncate">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The card where people will see it: in a README, or in the corner of a stream. */
function CardStage({
  options,
  owner,
  version,
  onThemeChange,
}: {
  options: EmbedSnippetOptions;
  owner: string;
  version: string;
  onThemeChange: (theme: EmbedTheme) => void;
}) {
  const url = buildEmbedUrl(PREVIEW_ROOT, options);
  const isLight = options.theme === 'light';

  if (options.kind === 'overlay') {
    return (
      <div className="w-full self-center px-5 py-7 sm:px-8 lg:px-10 lg:py-0">
        <div
          className={cn(
            'mx-auto flex aspect-video w-full max-w-[900px] items-end rounded-[12px] bg-[#15151a] p-[3%]',
            options.alignRight && 'justify-end',
          )}
        >
          <iframe
            title="OBS overlay"
            src={url}
            className={cn(
              'w-full max-w-[432px] border-0 bg-transparent [color-scheme:normal]',
              options.compact ? 'h-[92px]' : 'h-[116px]',
            )}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="w-full self-center px-5 py-7 sm:px-8 lg:px-10 lg:py-0">
      <div className="mx-auto max-w-[760px]">
        <div
          className={cn(
            'overflow-hidden rounded-[10px] transition-colors duration-200',
            isLight
              ? 'bg-white text-[#59636e] shadow-[inset_0_0_0_1px_#d1d9e0]'
              : 'bg-[#0d1117] text-[#9198a1] shadow-[inset_0_0_0_1px_#30363d]',
          )}
        >
          <p className="truncate px-5 pt-4 text-[13px] sm:px-8 sm:pt-6">
            {owner} / <span className={isLight ? 'text-[#1f2328]' : 'text-[#f0f6fc]'}>README.md</span>
          </p>
          <div className="flex items-center justify-center px-5 py-9 sm:px-8 sm:py-14">
            <img
              src={`${url}&_r=${encodeURIComponent(version)}`}
              alt={options.kind === 'stats' ? 'Your stats card' : 'Your now playing card'}
              className="block w-full max-w-[600px]"
            />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-1">
          <span className="text-[14px] text-[var(--ink-secondary)]">
            Follows each reader’s theme
          </span>
          <SegmentedControl
            aria-label="Show it in the theme"
            variant="plain"
            value={options.theme}
            options={THEME_OPTIONS}
            onChange={onThemeChange}
          />
        </div>
      </div>
    </div>
  );
}
