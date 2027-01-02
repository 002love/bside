import { useState } from 'react';
import { useMatches } from '@/components/jam/useMatches';
import { blendOrder, blendReason, blendReasonParts } from '@/components/library/blend/blendWords';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { ThingArt } from '@/components/library/ThingArt';
import { SheetHeader } from '@/components/ui/MenuSheet';
import { Sheet } from '@/components/ui/Sheet';
import { LazyTooltip } from '@/components/ui/LazyTooltip';
import { UserAvatar } from '@/components/UserAvatar';
import { cn } from '@/lib/utils';
import type { BlendedFor, Song } from '@/types/library';

const MOST = 4;

/**
 * The people a song of a blend is there for, overlapping left to right so that who brought the
 * song sits on the right, in front. Hovering shows why each person is there; pressing a face opens
 * them. On phones, a tap opens the list from below instead.
 */
export function BlendFaces({
  people,
  onInspect,
  className,
}: {
  people: readonly BlendedFor[];
  onInspect?: () => void;
  className?: string;
}) {
  const { open, selfUri } = useLibraryNav();
  const isTouch = useMatches('(hover: none)');
  if (people.length === 0) return null;

  const inOrder = blendOrder(people);
  // Keep the rightmost (most primary) faces if a group blend has more than four.
  const shown = inOrder.slice(-MOST);
  const byPriority = [...inOrder].reverse();
  const label = byPriority.map((person) => blendReason(person, selfUri)).join(', ');

  if (isTouch && onInspect) {
    return (
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        onClick={onInspect}
        className={cn(
          'tactile-press -my-2 inline-flex min-h-10 shrink-0 cursor-pointer items-center px-1',
          className,
        )}
      >
        {shown.map((person, index) => (
          <span
            key={person.uri}
            className={cn(
              'relative flex rounded-full bg-[var(--bg-canvas)] shadow-[0_0_0_2px_var(--bg-canvas)]',
              index > 0 && '-ml-1.5',
            )}
          >
            <UserAvatar
              name={person.name}
              imageUrl={person.image_url}
              size="sm"
              disableCrossfade
              className="pointer-events-none"
            />
          </span>
        ))}
      </button>
    );
  }

  return (
    <LazyTooltip
      side="top"
      contentClassName="px-3 py-2"
      content={<BlendReasons byPriority={byPriority} selfUri={selfUri} />}
    >
      {(trigger) => (
        <span
          {...trigger}
          role="group"
          aria-label={label}
          className={cn('inline-flex shrink-0', className)}
        >
          {shown.map((person, index) => (
            // With the keyboard, people are reached from the line at the top of the page.
            <button
              key={person.uri}
              type="button"
              tabIndex={-1}
              aria-label={blendReason(person, selfUri)}
              onClick={() => open(person.uri)}
              className={cn(
                'relative flex cursor-pointer rounded-full bg-[var(--bg-canvas)] shadow-[0_0_0_2px_var(--bg-canvas)] hover:z-10',
                index > 0 && '-ml-1.5',
              )}
            >
              <UserAvatar
                name={person.name}
                imageUrl={person.image_url}
                size="sm"
                disableCrossfade
                className="pointer-events-none"
              />
            </button>
          ))}
        </span>
      )}
    </LazyTooltip>
  );
}

function BlendReasons({
  byPriority,
  selfUri,
}: {
  byPriority: readonly BlendedFor[];
  selfUri: string | null;
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {byPriority.map((person) => {
        const { who, why } = blendReasonParts(person, selfUri);
        return (
          <li key={person.uri} className="flex items-center gap-2 text-[13px] leading-snug">
            <span aria-hidden="true" className="inline-flex shrink-0">
              <UserAvatar
                name={person.name}
                imageUrl={person.image_url}
                size="xs"
                disableCrossfade
                className="pointer-events-none"
              />
            </span>
            <span className="min-w-0">
              <span className="font-medium text-white">{who}</span>{' '}
              <span className="text-[var(--ink-secondary)]">{why}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Who a song of a blend is there for, coming up from the bottom on phones. */
export function BlendFacesSheet({
  song,
  onClose,
}: {
  song: Song | null;
  onClose: () => void;
}) {
  const { open, selfUri } = useLibraryNav();
  // The last song stays until the sheet has slid away.
  const [shown, setShown] = useState(song);
  if (song && song !== shown) setShown(song);
  if (!shown) return null;

  const byPriority = blendOrder(shown.blended_for ?? []).reverse();
  const title = shown.name || 'This song is gone';
  const artists = shown.artists.map((artist) => artist.name).join(', ');

  return (
    <Sheet
      open={song !== null}
      onClose={onClose}
      title={`Added by for ${title}`}
      header={
        <SheetHeader
          name={title}
          detail={artists || null}
          art={
            shown.cover_url && (
              <ThingArt kind="album" imageUrl={shown.cover_url} className="h-full w-full" />
            )
          }
        />
      }
    >
      <div className="min-h-0 overflow-y-auto overscroll-contain border-t border-[var(--hairline)] px-5 pt-1.5 pb-3">
        {byPriority.map((person) => {
          const { who, why } = blendReasonParts(person, selfUri);
          return (
            <button
              key={person.uri}
              type="button"
              onClick={() => {
                onClose();
                open(person.uri);
              }}
              className="flex min-h-13 w-full cursor-pointer items-center gap-3.5 py-2 text-left text-[15px] leading-snug focus-visible:bg-white/[0.08] focus-visible:outline-none active:opacity-60"
            >
              <span aria-hidden="true" className="inline-flex shrink-0">
                <UserAvatar
                  name={person.name}
                  imageUrl={person.image_url}
                  size="md"
                  disableCrossfade
                  className="pointer-events-none"
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="font-medium text-white">{who}</span>{' '}
                <span className="text-[var(--ink-secondary)]">{why}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}
