import { TEXT_LINK_CLASS } from '@/components/settings/shared';
import { bareAddress } from '@/lib/addresses';
import { cn } from '@/lib/utils';

export interface LinkRoute {
  /** `direct`: people open this bside itself, at `address`. `spotify`: native Spotify Jam. */
  via: 'relay' | 'direct' | 'spotify';
  /** What people open, `null` while there is none. */
  address: string | null;
}

export interface LinkLane {
  title: string;
  /** Who opens the link. */
  from: string;
  /** `null` while nothing is shared. */
  route: LinkRoute | null;
  label: string;
  onAction?: () => void;
}

/** How people get to this bside, drawn as a line with stops. */
export function LinkMap({ lanes }: { lanes: readonly LinkLane[] }) {
  return (
    <div className="w-full self-center px-5 py-7 sm:px-8 lg:max-h-full lg:overflow-y-auto lg:px-10 lg:py-3">
      <div className="mx-auto max-w-[680px] space-y-8 lg:space-y-12 lg:[@media(max-height:640px)]:space-y-4">
        {lanes.map((lane) => (
          <Lane key={lane.title} {...lane} />
        ))}
      </div>
    </div>
  );
}

function Lane({ title, from, route, label, onAction }: LinkLane) {
  const address = route && (route.address ? bareAddress(route.address) : 'No address yet');
  const home = { name: 'Your bside', address: route?.via === 'direct' ? address : null };
  const middle =
    route?.via === 'relay'
      ? [{ name: 'Relay', address }]
      : route?.via === 'spotify'
        ? [{ name: 'Spotify', address: route.address }]
        : [];
  const stops = [{ name: from, address: null }, ...middle, home];
  return (
    <section>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h3 className="text-[19px] font-semibold tracking-[-0.02em] text-white lg:text-[24px]">
          {title}
          {!route && (
            <span className="ml-3 text-[14px] font-normal tracking-normal text-[var(--ink-secondary)] lg:text-[16px]">
              Not shared
            </span>
          )}
        </h3>
        {onAction ? (
          <button type="button" onClick={onAction} className={TEXT_LINK_CLASS}>
            {label}
          </button>
        ) : (
          <span className="text-[14px] text-[var(--ink-secondary)]">{label}</span>
        )}
      </div>
      <ol
        className={cn(
          'relative mt-6 flex justify-between lg:mt-8 lg:[@media(max-height:640px)]:mt-4',
          "before:absolute before:inset-x-1 before:top-[5px] before:h-0.5 before:content-['']",
          route ? 'before:bg-[var(--accent-ember)]' : 'before:bg-[var(--surface-raised)]',
        )}
      >
        {stops.map((stop, index) => {
          const isLast = index === stops.length - 1;
          return (
            <li
              key={stop.name}
              className={cn(
                'relative flex min-w-0 flex-1 flex-col',
                index === 0 ? 'items-start' : isLast ? 'items-end text-right' : 'items-center text-center',
                // The stop people open gets the room its address needs.
                stop.address && 'flex-[1.6]',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'h-3 w-3 rounded-full',
                  route ? 'bg-[var(--accent-ember)]' : 'bg-[#33333c]',
                )}
              />
              <span className="mt-3 text-[14px] text-[var(--ink-secondary)] lg:text-[15px]">
                {stop.name}
              </span>
              {stop.address && (
                <span
                  className={cn(
                    'mt-0.5 max-w-full text-[15px] font-medium break-words lg:text-[18px]',
                    route?.address ? 'text-white' : 'text-[var(--warning)]',
                  )}
                >
                  {stop.address}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
