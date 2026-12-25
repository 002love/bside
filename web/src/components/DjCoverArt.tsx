import { cn } from '@/lib/utils';

/** Turntable for Spotify's DJ, which has no artwork of its own. */
export function DjCoverArt({ simplified, className }: { simplified: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className={cn('block', className)}>
      <rect width="100" height="100" fill="#1f35c9" />

      <circle cx="46" cy="55" r="31" fill="#0a0e2e" />
      {!simplified && (
        <>
          <g fill="none" stroke="#ffffff" strokeOpacity="0.13">
            <circle cx="46" cy="55" r="26.5" />
            <circle cx="46" cy="55" r="22.5" />
            <circle cx="46" cy="55" r="18.5" />
          </g>
          {/* Light catching the grooves */}
          <path
            fill="#ffffff"
            fillOpacity="0.1"
            d="M46 55 24.1 33.1A31 31 0 0 1 37.4 25.2ZM46 55 67.9 76.9A31 31 0 0 1 54.6 84.8Z"
          />
        </>
      )}
      <circle cx="46" cy="55" r={simplified ? 14 : 12.5} fill="#3df58a" />
      <circle cx="46" cy="55" r={simplified ? 4 : 2.6} fill="#0a0e2e" />

      <path
        d="M82 20V47L66 63"
        fill="none"
        stroke="#ffffff"
        strokeWidth={simplified ? 7 : 4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {!simplified && (
        <>
          <circle cx="82" cy="20" r="6.5" fill="#ffffff" />
          <circle cx="82" cy="20" r="2.4" fill="#1f35c9" />
        </>
      )}
    </svg>
  );
}
