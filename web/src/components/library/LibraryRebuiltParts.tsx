import { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  FileMusic,
  FileSpreadsheet,
  LayoutGrid,
  Link2,
  ListMusic,
  Rows3,
  Search,
  X,
} from 'lucide-react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { LibraryOrderSelect } from '@/components/library/LibraryOrderSelect';
import {
  asCsv,
  asM3u8,
  fileNameOf,
  openLabelOf,
  REBUILT_KINDS,
  REBUILT_ORDERS,
  type RebuiltKind,
  type RebuiltOrder,
  type RebuiltView,
} from '@/components/library/LibraryRebuilt';
import { RoomMenu, RoomMenuItem, RoomMenuSeparator } from '@/components/room/RoomMenu';
import { Input } from '@/components/ui/input';
import { cn, downloadTextFile } from '@/lib/utils';
import type { RebuiltTrack } from '@/types/api';

export function RebuiltField({
  value,
  label,
  clearLabel,
  onChange,
  className,
}: {
  value: string;
  label: string;
  clearLabel: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <div className={cn('relative', className)}>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
      />
      <Input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        className="h-10 rounded-full border-transparent bg-[#17171b] pr-10 pl-10 text-[14px] hover:border-transparent focus-visible:bg-[#1b1b21]"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={clearLabel}
          className="absolute top-0 right-0 flex h-10 w-10 cursor-pointer items-center justify-center rounded-full text-[var(--ink-secondary)] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none focus-visible:ring-inset"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

const VIEWS = [
  { value: 'list', title: 'Show as a list', Icon: Rows3 },
  { value: 'gallery', title: 'Switch to gallery cover grid', Icon: LayoutGrid },
] as const;

/** Search, kind, order and view. Beside an open playlist they stand below each other. */
export function RebuiltTools({
  query,
  kind,
  order,
  view,
  onQuery,
  onKind,
  onOrder,
  onView,
}: {
  query: string;
  kind: RebuiltKind;
  order: RebuiltOrder;
  view: RebuiltView;
  onQuery: (query: string) => void;
  onKind: (kind: RebuiltKind) => void;
  onOrder: (order: RebuiltOrder) => void;
  onView: (view: RebuiltView) => void;
}) {
  const isGallery = view === 'gallery';
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5">
      <RebuiltField
        value={query}
        label="Search playlists"
        clearLabel="Clear playlist search"
        onChange={onQuery}
        className={cn('w-full', isGallery && '@2xl:w-64')}
      />
      <div role="group" aria-label="What to show" className="flex gap-x-[18px]">
        {REBUILT_KINDS.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            aria-pressed={value === kind}
            onClick={() => onKind(value)}
            className={cn(
              'h-10 cursor-pointer rounded-[4px] text-[14px] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
              value === kind ? 'text-white' : 'text-[var(--ink-secondary)]',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        className={cn('flex w-full items-center justify-between gap-5', isGallery && '@2xl:ml-auto @2xl:w-auto')}
      >
        <LibraryOrderSelect
          label="Order of the playlists"
          value={order}
          options={REBUILT_ORDERS}
          align="start"
          onChange={onOrder}
        />
        <div role="group" aria-label="View" className="-mr-2 flex">
          {VIEWS.map(({ value, title, Icon }) => (
            <button
              key={value}
              type="button"
              title={title}
              aria-label={title}
              aria-pressed={value === view}
              onClick={() => onView(value)}
              className={cn(
                'tactile-press-icon flex h-10 w-9 cursor-pointer items-center justify-center rounded-[4px] focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none',
                value === view
                  ? 'text-[var(--accent-ember)]'
                  : 'text-[var(--ink-secondary)] hover:text-white',
              )}
            >
              <Icon aria-hidden="true" className="h-[18px] w-[18px]" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Leads from what friends played to the page of the playlist or album itself. */
export function OpenThing({ uri, isPrivate }: { uri: string; isPrivate: boolean }) {
  const { open } = useLibraryNav();
  const label = openLabelOf(uri, isPrivate);
  if (!label) return null;
  return (
    <button
      type="button"
      onClick={() => open(uri)}
      className="tactile-press inline-flex h-10 cursor-pointer items-center rounded-full bg-[#1b1b21] px-5 text-[14px] font-medium text-white hover:bg-[#26262d] focus-visible:ring-2 focus-visible:ring-white/50 focus-visible:outline-none"
    >
      {label}
    </button>
  );
}

const NOTE_MS = 1800;

/** Taking the songs elsewhere, behind three dots. */
export function RebuiltMenu({
  title,
  fileName,
  contextUri,
  spotifyUrl,
  tracks,
  shownTracks,
}: {
  title: string;
  fileName: string;
  contextUri: string | null;
  spotifyUrl: string | null;
  tracks: readonly RebuiltTrack[];
  /** Only what the filter leaves over is copied. */
  shownTracks: readonly RebuiltTrack[];
}) {
  const [note, setNote] = useState<string | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async (text: string) => {
    let next = 'Copied';
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      next = 'The browser did not allow copying';
    }
    setNote(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNote(null), NOTE_MS);
  };
  const links = shownTracks.map((track) => track.spotify_url).filter(Boolean);
  const isEmpty = tracks.length === 0;

  return (
    <div className="flex items-center gap-1">
      <RoomMenu label={`More for ${title}`} className="h-10 w-10">
        {spotifyUrl && (
          <>
            <RoomMenuItem
              icon={<ExternalLink />}
              onSelect={() => window.open(spotifyUrl, '_blank', 'noopener,noreferrer')}
            >
              Open in Spotify
            </RoomMenuItem>
            <RoomMenuSeparator />
          </>
        )}
        <RoomMenuItem
          icon={<FileMusic />}
          disabled={isEmpty}
          onSelect={() =>
            downloadTextFile(`${fileNameOf(fileName)}.m3u8`, asM3u8(title, tracks), 'audio/x-mpegurl')
          }
        >
          Save as .m3u8
        </RoomMenuItem>
        <RoomMenuItem
          icon={<FileSpreadsheet />}
          disabled={isEmpty}
          onSelect={() => downloadTextFile(`${fileNameOf(fileName)}.csv`, asCsv(tracks), 'text/csv')}
        >
          Save as .csv
        </RoomMenuItem>
        <RoomMenuSeparator />
        <RoomMenuItem
          icon={<ListMusic />}
          disabled={links.length === 0}
          onSelect={() => void copy(links.join('\n'))}
        >
          Copy the links of the songs
        </RoomMenuItem>
        {contextUri && (
          <RoomMenuItem icon={<Link2 />} onSelect={() => void copy(contextUri)}>
            Copy the Spotify address
          </RoomMenuItem>
        )}
      </RoomMenu>
      <span role="status" className="text-[13px] text-[var(--ink-secondary)]">
        {note}
      </span>
    </div>
  );
}
