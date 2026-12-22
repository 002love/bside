import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  SettingsButton,
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/primitives';
import { useSettingsSave } from '@/components/settings/shared';
import { SegmentedControl } from '@/components/ui/segmented';
import { useEmbedSettings } from '@/hooks/useEmbedSettings';
import {
  LOCAL_EMBED_ROOT,
  buildEmbedUrl,
  buildReadmeSnippet,
  hasCompactChoice,
  hasLayoutChoice,
  isRelayUrl,
  normalizeBaseUrl,
} from '@/lib/embedsApi';
import { cn, formatRelativeTime } from '@/lib/utils';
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

const COPY_FEEDBACK_MS = 1800;

const URL_INPUT_CLASS =
  'h-8 w-full rounded-[8px] bg-[var(--surface-raised)] px-2.5 font-mono text-[12px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] transition-shadow placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.28),0_0_0_3px_rgba(255,255,255,0.06)] focus:outline-none sm:w-[250px]';

function LoadingSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true" aria-label="Loading embed settings">
      {[1, 3].map((rows, i) => (
        <div key={i} className="space-y-2.5">
          <div className="mx-1 h-3 w-28 rounded-full bg-[var(--surface-raised)]" />
          <SettingsGroup>
            {Array.from({ length: rows }).map((_, r) => (
              <div key={r} className="flex items-center justify-between gap-6 px-4 py-4">
                <div className="space-y-2">
                  <div className="h-3 w-44 rounded-full bg-[var(--surface-raised)]" />
                  <div className="h-2.5 w-64 max-w-[40vw] rounded-full bg-[var(--surface-raised)]/70" />
                </div>
                <div className="h-[22px] w-[38px] rounded-full bg-[var(--surface-raised)]" />
              </div>
            ))}
          </SettingsGroup>
        </div>
      ))}
    </div>
  );
}

function CardOption({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="text-[12.5px] text-[var(--ink-body)]">{label}</span>
      {children}
    </div>
  );
}

/** The switch that sends the cards to a relay, the relay's address and how it is going. */
function RelayRows({
  data,
  onSave,
}: {
  data: EmbedSettingsResponse;
  onSave: (patch: EmbedSettingsPatch) => void;
}) {
  const { settings, relay, default_relay_url: defaultUrl } = data;
  const [draft, setDraft] = useState<string | null>(null);
  const url = draft ?? settings.relay_url ?? '';
  const isInvalid = draft === null ? false : draft.trim() !== '' && !isRelayUrl(draft.trim());
  const hasRelay = Boolean(settings.relay_url ?? defaultUrl);

  const commit = () => {
    if (draft === null || isInvalid) return;
    setDraft(null);
    const next = draft.trim() || null;
    if (next !== settings.relay_url) onSave({ relay_url: next });
  };

  let status: string | null;
  if (isInvalid) status = 'Enter an address that starts with https://';
  else if (relay.error) status = relay.error;
  else if (!hasRelay) status = 'Enter the address of a relay to turn this on.';
  else if (!settings.relay_enabled)
    status = settings.relay_url ? null : 'Leave this empty to use the shared bside relay.';
  else if (!relay.card_base_url) status = 'Connecting…';
  else if (!relay.last_update_ms) status = 'Waiting for your Spotify account.';
  else status = `Your cards are online. Last update: ${formatRelativeTime(relay.last_update_ms)}`;

  return (
    <>
      <SettingsSwitchRow
        label="Share cards through a relay"
        description="For a computer GitHub can't reach. bside sends your current track and listening totals to a public server, which draws your README cards. Friends are never included, and turning this off deletes your cards there."
        checked={settings.relay_enabled}
        disabled={!hasRelay && !settings.relay_enabled}
        onCheckedChange={(checked) => onSave({ relay_enabled: checked })}
      />
      <SettingsRow
        label="Relay address"
        description={
          status && (
            <span
              role="status"
              className={cn((isInvalid || relay.error) && 'text-[var(--warning)]')}
            >
              {status}
            </span>
          )
        }
        stack
        control={
          <input
            type="url"
            value={url}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            placeholder={defaultUrl ?? 'https://relay.example.com'}
            aria-label="Relay address"
            aria-invalid={isInvalid || undefined}
            className={URL_INPUT_CLASS}
          />
        }
      />
    </>
  );
}

export function EmbedSettings() {
  const {
    data,
    error,
    pendingTokenAction,
    revealedToken,
    update,
    generateToken,
    revokeToken,
  } = useEmbedSettings(true);
  const { track } = useSettingsSave();

  const [kind, setKind] = useState<EmbedKind>('now-playing');
  const [style, setStyle] = useState<EmbedStyle>('native');
  const [compact, setCompact] = useState(false);
  const [cardTheme, setCardTheme] = useState<EmbedTheme>('dark');
  const [metric, setMetric] = useState<EmbedStatsMetric>('plays');
  const [layout, setLayout] = useState<EmbedStatsLayout>('calendar');
  const [alignRight, setAlignRight] = useState(false);
  const [hideIdle, setHideIdle] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [baseUrlDraft, setBaseUrlDraft] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'snippet' | 'url' | 'token' | null>(null);

  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(null), COPY_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8787';
  // An OBS overlay has one theme. README cards follow each reader, so theirs is only a preview.
  const previewTheme: EmbedTheme =
    kind === 'overlay' ? (data?.settings.default_theme ?? 'dark') : cardTheme;
  const days = data?.settings.default_stats_days ?? 30;
  const displayedBaseUrl = baseUrlDraft ?? data?.settings.public_base_url ?? '';

  const snippetOpts = useMemo(
    () => ({
      kind,
      style,
      theme: previewTheme,
      compact,
      days,
      metric,
      layout,
      alignRight,
      hideIdle,
    }),
    [kind, style, previewTheme, compact, days, metric, layout, alignRight, hideIdle],
  );

  const effectiveBaseUrl = useMemo(
    () => normalizeBaseUrl(displayedBaseUrl || data?.settings.public_base_url, origin),
    [displayedBaseUrl, data?.settings.public_base_url, origin],
  );

  // README cards come from the relay when it is on. The overlay is always served from here.
  const usesRelay = kind !== 'overlay' && (data?.settings.relay_enabled ?? false);
  const relayRoot = data?.relay.card_base_url ?? null;
  const publicRoot = usesRelay ? relayRoot : `${effectiveBaseUrl}${LOCAL_EMBED_ROOT}`;
  const previewRoot = usesRelay ? relayRoot : LOCAL_EMBED_ROOT;

  const cardUrl = (root: string | null) =>
    root === null ? null : buildEmbedUrl(root, snippetOpts);
  const previewCardUrl = cardUrl(previewRoot);
  // A relay card is loaded again whenever the relay got something new.
  const previewVersion = usesRelay ? `${previewNonce}-${data?.relay.last_update_ms}` : previewNonce;
  const previewUrl =
    previewCardUrl && `${previewCardUrl}${previewCardUrl.includes('?') ? '&' : '?'}_r=${previewVersion}`;
  const publicUrl = cardUrl(publicRoot);
  const readmeSnippet = publicRoot === null ? null : buildReadmeSnippet(publicRoot, snippetOpts);

  const copyText = async (text: string, key: 'snippet' | 'url' | 'token') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
    } catch {
      // Clipboard API unavailable in insecure context; ignore silently.
    }
  };

  if (!data) {
    return error ? (
      <SettingsNotice tone="danger">
        Couldn&apos;t load embed settings. {error.message}
      </SettingsNotice>
    ) : (
      <LoadingSkeleton />
    );
  }

  const { settings } = data;
  const save = (patch: EmbedSettingsPatch) => track(update(patch));

  const isOn = settings.enabled || settings.relay_enabled;
  const kindEnabled =
    (usesRelay || settings.enabled) &&
    ((kind === 'now-playing' && settings.show_now_playing) ||
      (kind === 'stats' && settings.show_stats) ||
      (kind === 'overlay' && settings.show_overlay));

  const commitBaseUrl = () => {
    const trimmed = displayedBaseUrl.trim();
    setBaseUrlDraft(null);
    const nextValue = trimmed.length > 0 ? trimmed : null;
    if (nextValue === (settings.public_base_url ?? null)) return;
    save({ public_base_url: nextValue });
  };

  const isLocalOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(
    effectiveBaseUrl,
  );

  return (
    <div className="space-y-8">
      <SettingsGroup>
        <SettingsSwitchRow
          label="Enable public embeds"
          description="Serve live SVG badges and an OBS overlay under /embed/* for your own account. Friend activity and playback controls stay private."
          checked={settings.enabled}
          onCheckedChange={(checked) => {
            save({ enabled: checked });
            if (checked) setPreviewNonce((n) => n + 1);
          }}
        />
        <RelayRows data={data} onSave={save} />
      </SettingsGroup>

      <SettingsSection
        title="Live preview & README snippet"
        description="Pick a card, then paste the snippet into your README. Covers are part of the image, so nothing else has to load."
        aside={
          kindEnabled &&
          previewCardUrl && (
            <div className="flex items-center gap-1.5">
              <SettingsButton
                variant="ghost"
                className="h-7 px-2 text-[12px]"
                onClick={() => setPreviewNonce((n) => n + 1)}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </SettingsButton>
              <a
                href={previewCardUrl}
                target="_blank"
                rel="noreferrer"
                className="tactile-press inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[12px] font-medium text-[var(--ink-body)] transition-colors hover:bg-[var(--surface-raised)] hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open
              </a>
            </div>
          )
        }
      >
        <SettingsGroup disabled={!isOn}>
          <div className="space-y-3.5 px-4 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <SegmentedControl
                aria-label="Embed card type"
                size="sm"
                className="w-full sm:w-[300px]"
                value={kind}
                options={[
                  { value: 'now-playing', label: 'Now playing' },
                  { value: 'stats', label: 'Stats' },
                  { value: 'overlay', label: 'OBS overlay' },
                ]}
                onChange={setKind}
              />

              <div className="flex items-center gap-2">
                <SegmentedControl
                  aria-label={kind === 'overlay' ? 'Overlay theme' : 'Preview theme'}
                  size="sm"
                  className="w-[120px]"
                  value={previewTheme}
                  options={[
                    { value: 'dark', label: 'Dark' },
                    { value: 'light', label: 'Light' },
                  ]}
                  onChange={(theme) => {
                    if (kind === 'overlay') save({ default_theme: theme });
                    else setCardTheme(theme);
                  }}
                />

                {hasCompactChoice(snippetOpts) && (
                  <SegmentedControl
                    aria-label="Card size"
                    size="sm"
                    className="w-[144px]"
                    value={compact ? 'compact' : 'standard'}
                    options={[
                      { value: 'standard', label: 'Standard' },
                      { value: 'compact', label: 'Compact' },
                    ]}
                    onChange={(v) => setCompact(v === 'compact')}
                  />
                )}
              </div>
            </div>

            {kind !== 'overlay' && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 rounded-[10px] bg-[var(--surface-nav)]/70 px-3 py-2 shadow-[inset_0_0_0_1px_var(--hairline)]">
                <CardOption label="Style">
                  <SegmentedControl
                    aria-label="Card style"
                    size="sm"
                    value={style}
                    options={EMBED_STYLE_OPTIONS.map((o) => ({ value: o.style, label: o.label }))}
                    onChange={setStyle}
                  />
                </CardOption>
                {kind === 'stats' && (
                  <>
                    <CardOption label="Period">
                      <SegmentedControl
                        aria-label="Stats period"
                        size="sm"
                        mono
                        className="w-[136px]"
                        value={days}
                        options={STATS_DAY_OPTIONS.map((o) => ({ value: o.days, label: o.label }))}
                        onChange={(d) => {
                          save({ default_stats_days: d });
                        }}
                      />
                    </CardOption>
                    <CardOption label="Count">
                      <SegmentedControl
                        aria-label="What the card counts"
                        size="sm"
                        className="w-[196px]"
                        value={metric}
                        options={STATS_METRIC_OPTIONS.map((o) => ({
                          value: o.metric,
                          label: o.label,
                        }))}
                        onChange={setMetric}
                      />
                    </CardOption>
                  </>
                )}
                {hasLayoutChoice(snippetOpts) && (
                  <CardOption label="Days as">
                    <SegmentedControl
                      aria-label="How days are drawn"
                      size="sm"
                      className="w-[148px]"
                      value={layout}
                      options={[
                        { value: 'calendar', label: 'Calendar' },
                        { value: 'bars', label: 'Bars' },
                      ]}
                      onChange={setLayout}
                    />
                  </CardOption>
                )}
              </div>
            )}

            {kind === 'overlay' && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-[var(--surface-nav)]/70 px-3 py-2 shadow-[inset_0_0_0_1px_var(--hairline)]">
                <div className="flex items-center gap-2.5">
                  <span className="text-[12.5px] text-[var(--ink-body)]">Alignment</span>
                  <SegmentedControl
                    aria-label="Overlay alignment"
                    size="sm"
                    className="w-[120px]"
                    value={alignRight ? 'right' : 'left'}
                    options={[
                      { value: 'left', label: 'Left' },
                      { value: 'right', label: 'Right' },
                    ]}
                    onChange={(v) => setAlignRight(v === 'right')}
                  />
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-[var(--ink-body)] select-none">
                  <input
                    type="checkbox"
                    checked={hideIdle}
                    onChange={(e) => setHideIdle(e.target.checked)}
                    className="h-3.5 w-3.5 rounded accent-[var(--accent-ember)]"
                  />
                  Hide when idle
                </label>
              </div>
            )}

            {/* Preview surface */}
            <div
              className={cn(
                'flex items-center justify-center overflow-x-auto rounded-[11px] p-5 shadow-[inset_0_0_0_1px_var(--hairline)]',
                kind === 'stats' ? 'min-h-[194px]' : 'min-h-[144px]',
                kind === 'overlay'
                  ? previewTheme === 'light'
                    ? 'bg-[#f1f1f4]'
                    : 'bg-[#050507]'
                  : previewTheme === 'light'
                    ? 'bg-white'
                    : 'bg-[#0d1117]',
              )}
            >
              {!kindEnabled ? (
                <p className="text-center text-[12.5px] text-[var(--ink-muted)]">
                  {!isOn
                    ? 'Turn on public embeds or a relay above to preview your live badge.'
                    : kind === 'overlay' && !settings.enabled
                      ? 'The overlay comes from this computer. Turn on public embeds to use it.'
                      : 'This badge endpoint is turned off below.'}
                </p>
              ) : !previewUrl ? (
                <p className="text-center text-[12.5px] text-[var(--ink-muted)]">
                  The relay has no place for your cards yet.
                </p>
              ) : kind === 'overlay' ? (
                <iframe
                  key={previewUrl}
                  title="OBS overlay preview"
                  src={previewUrl}
                  className={cn(
                    'w-full max-w-[432px] border-0 bg-transparent',
                    compact ? 'h-[92px]' : 'h-[116px]',
                  )}
                />
              ) : (
                <img
                  key={previewUrl}
                  src={previewUrl}
                  alt={kind === 'now-playing' ? 'Now playing SVG preview' : 'Listening stats SVG preview'}
                  className="block max-w-full"
                />
              )}
            </div>

            {/* Snippet & copy */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[var(--ink-body)]">
                  {kind === 'overlay' ? 'OBS Browser Source URL' : 'GitHub README snippet'}
                </span>
                <div className="flex items-center gap-1.5">
                  {kind !== 'overlay' && (
                    <SettingsButton
                      variant="ghost"
                      className="h-7 px-2.5 text-[12px]"
                      disabled={publicUrl === null}
                      onClick={() => publicUrl !== null && void copyText(publicUrl, 'url')}
                    >
                      {copiedKey === 'url' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[var(--accent-sage)]" />
                          Copied URL
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy URL
                        </>
                      )}
                    </SettingsButton>
                  )}
                  <SettingsButton
                    variant="primary"
                    className="h-7 px-2.5 text-[12px]"
                    disabled={readmeSnippet === null}
                    onClick={() => readmeSnippet !== null && void copyText(readmeSnippet, 'snippet')}
                  >
                    {copiedKey === 'snippet' ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        {kind === 'overlay' ? 'Copy URL' : 'Copy snippet'}
                      </>
                    )}
                  </SettingsButton>
                </div>
              </div>

              <pre className="overflow-x-auto rounded-[9px] bg-[var(--surface-nav)] px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-[#d7d7e0] shadow-[inset_0_0_0_1px_var(--hairline)] select-all">
                {readmeSnippet ?? 'Your snippet appears here once the relay answers.'}
              </pre>
              {kind !== 'overlay' && (
                <p className="text-[12px] text-[var(--ink-muted)]">
                  Readers see the version that matches their own GitHub theme. A click opens{' '}
                  {kind === 'now-playing' ? 'the track on Spotify' : 'bside on GitHub'}.
                </p>
              )}
            </div>
          </div>

          {(settings.enabled || !settings.relay_enabled) && (
            <SettingsRow
              label="Public URL"
              description="Optional HTTPS origin of your reverse proxy (e.g. https://bside.example.com) used in copied snippets."
              stack
              control={
                <input
                  type="url"
                  value={displayedBaseUrl}
                  onChange={(e) => {
                    setBaseUrlDraft(e.target.value);
                  }}
                  onBlur={commitBaseUrl}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  placeholder={origin}
                  aria-label="Public base URL for embeds"
                  className={URL_INPUT_CLASS}
                />
              }
            />
          )}
        </SettingsGroup>

        {settings.enabled && !usesRelay && isLocalOrigin && (
          <SettingsNotice tone="info">
            GitHub READMEs fetch badges over the public internet. Expose{' '}
            <code className="font-mono text-white">/embed/*</code> behind a reverse proxy or
            Cloudflare/Tailscale tunnel, then set your public HTTPS URL above. Without a public
            address, share the cards through a relay instead.
          </SettingsNotice>
        )}
      </SettingsSection>

      <SettingsSection title="Endpoints">
        <SettingsGroup disabled={!isOn}>
          <SettingsSwitchRow
            label="Now playing badge"
            description="Serves /embed/now-playing.svg with your current or most recently played track."
            checked={settings.show_now_playing}
            onCheckedChange={(checked) => save({ show_now_playing: checked })}
          />
          <SettingsSwitchRow
            label="Listening stats badge"
            description="Serves /embed/stats.svg with your top artists and how much you listened each day."
            checked={settings.show_stats}
            onCheckedChange={(checked) => save({ show_stats: checked })}
          />
          <SettingsSwitchRow
            label="OBS stream overlay"
            description="Serves /embed/overlay and the scoped /embed/stream live feed (420 × 120 recommended)."
            checked={settings.show_overlay}
            onCheckedChange={(checked) => save({ show_overlay: checked })}
          />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="Remote API token"
        description="Optional Bearer token so native clients (desktop players, scripts) can call /api/* remotely without weakening browser CSRF protection."
      >
        <SettingsGroup>
          <SettingsRow
            icon={<KeyRound className="h-4 w-4" />}
            label="Bearer authentication"
            description={
              data.api_token_source === 'env_or_cli'
                ? 'Managed by --api-token or BSIDE_API_TOKEN.'
                : data.api_token_configured
                  ? `Active token: ${data.api_token_preview ?? '••••••••'}`
                  : 'Not configured. Local browser access works as usual.'
            }
            control={
              data.api_token_source === 'env_or_cli' ? (
                <span className="rounded-[7px] bg-[var(--surface-raised)] px-2.5 py-1 font-mono text-[11.5px] text-[var(--ink-body)] shadow-[inset_0_0_0_1px_var(--hairline)]">
                  CLI / env
                </span>
              ) : (
                <div className="flex items-center gap-1.5">
                  <SettingsButton
                    disabled={pendingTokenAction !== null}
                    onClick={() => track(generateToken())}
                  >
                    {pendingTokenAction === 'generate' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : null}
                    {data.api_token_configured ? 'Rotate' : 'Generate'}
                  </SettingsButton>
                  {data.api_token_configured && (
                    <SettingsButton
                      variant="danger"
                      disabled={pendingTokenAction !== null}
                      onClick={() => track(revokeToken())}
                      aria-label="Revoke API token"
                    >
                      {pendingTokenAction === 'revoke' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      Revoke
                    </SettingsButton>
                  )}
                </div>
              )
            }
          >
            {revealedToken && (
              <div className="space-y-2 rounded-[10px] bg-[var(--surface-nav)] p-3 shadow-[inset_0_0_0_1px_var(--hairline-strong)]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-white">
                    Copy this token now — it won&apos;t be shown again.
                  </span>
                  <SettingsButton
                    variant="primary"
                    className="h-7 px-2.5 text-[12px]"
                    onClick={() => void copyText(revealedToken, 'token')}
                  >
                    {copiedKey === 'token' ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        Copy token
                      </>
                    )}
                  </SettingsButton>
                </div>
                <pre className="overflow-x-auto font-mono text-[11.5px] text-[var(--accent-sage)] select-all">
                  Authorization: Bearer {revealedToken}
                </pre>
              </div>
            )}
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      {error && <SettingsNotice tone="danger">{error.message}</SettingsNotice>}
    </div>
  );
}
