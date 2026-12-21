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
  buildEmbedPath,
  buildEmbedUrl,
  buildReadmeSnippet,
  hasLayoutChoice,
  normalizeBaseUrl,
} from '@/lib/embedsApi';
import { cn } from '@/lib/utils';
import {
  STATS_DAY_OPTIONS,
  STATS_METRIC_OPTIONS,
  type EmbedKind,
  type EmbedSettingsPatch,
  type EmbedStatsLayout,
  type EmbedStatsMetric,
  type EmbedTheme,
} from '@/types/embeds';

const COPY_FEEDBACK_MS = 1800;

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
    () => ({ kind, theme: previewTheme, compact, days, metric, layout, alignRight, hideIdle }),
    [kind, previewTheme, compact, days, metric, layout, alignRight, hideIdle],
  );

  const effectiveBaseUrl = useMemo(
    () => normalizeBaseUrl(displayedBaseUrl || data?.settings.public_base_url, origin),
    [displayedBaseUrl, data?.settings.public_base_url, origin],
  );

  const previewPath = useMemo(() => {
    const path = buildEmbedPath(snippetOpts);
    const sep = path.includes('?') ? '&' : '?';
    return `${path}${sep}_r=${previewNonce}`;
  }, [snippetOpts, previewNonce]);

  const publicUrl = useMemo(
    () => buildEmbedUrl(effectiveBaseUrl, snippetOpts),
    [effectiveBaseUrl, snippetOpts],
  );

  const readmeSnippet = useMemo(
    () => buildReadmeSnippet(effectiveBaseUrl, snippetOpts),
    [effectiveBaseUrl, snippetOpts],
  );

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

  const kindEnabled =
    settings.enabled &&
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
      </SettingsGroup>

      <SettingsSection
        title="Live preview & README snippet"
        description="Pick a card, then paste the snippet into your README. Covers are part of the image, so nothing else has to load."
        aside={
          kindEnabled && (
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
                href={buildEmbedPath(snippetOpts)}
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
        <SettingsGroup disabled={!settings.enabled}>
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
              </div>
            </div>

            {kind === 'stats' && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5 rounded-[10px] bg-[var(--surface-nav)]/70 px-3 py-2 shadow-[inset_0_0_0_1px_var(--hairline)]">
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
                    options={STATS_METRIC_OPTIONS.map((o) => ({ value: o.metric, label: o.label }))}
                    onChange={setMetric}
                  />
                </CardOption>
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
                  {settings.enabled
                    ? 'This badge endpoint is turned off below.'
                    : 'Turn on public embeds above to preview your live badge.'}
                </p>
              ) : kind === 'overlay' ? (
                <iframe
                  key={previewPath}
                  title="OBS overlay preview"
                  src={previewPath}
                  className={cn(
                    'w-full max-w-[432px] border-0 bg-transparent',
                    compact ? 'h-[92px]' : 'h-[116px]',
                  )}
                />
              ) : (
                <img
                  key={previewPath}
                  src={previewPath}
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
                      onClick={() => void copyText(publicUrl, 'url')}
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
                    onClick={() => void copyText(readmeSnippet, 'snippet')}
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
                {readmeSnippet}
              </pre>
              {kind !== 'overlay' && (
                <p className="text-[12px] text-[var(--ink-muted)]">
                  Readers see the version that matches their own GitHub theme.
                </p>
              )}
            </div>
          </div>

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
                className="h-8 w-full rounded-[8px] bg-[var(--surface-raised)] px-2.5 font-mono text-[12px] text-white shadow-[inset_0_0_0_1px_var(--hairline-strong)] transition-shadow placeholder:text-[var(--ink-muted)] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.28),0_0_0_3px_rgba(255,255,255,0.06)] focus:outline-none sm:w-[250px]"
              />
            }
          />
        </SettingsGroup>

        {settings.enabled && isLocalOrigin && (
          <SettingsNotice tone="info">
            GitHub READMEs fetch badges over the public internet. Expose{' '}
            <code className="font-mono text-white">/embed/*</code> behind a reverse proxy or
            Cloudflare/Tailscale tunnel, then set your public HTTPS URL above.
          </SettingsNotice>
        )}
      </SettingsSection>

      <SettingsSection title="Endpoints">
        <SettingsGroup disabled={!settings.enabled}>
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
