import type { ReactNode } from 'react';
import { ThingArt, type ThingArtKind } from '@/components/library/ThingArt';
import { useLibraryNav } from '@/components/library/LibraryNav';

export interface TileProps {
  uri: string;
  kind: Exclude<ThingArtKind, 'folder' | 'folder-open'>;
  name: string;
  /** Under the name: who made it, the year, how many songs. */
  detail?: ReactNode;
  imageUrl: string | null;
}

/** Something to open or play in a grid: a cover with its name below. */
export function Tile({ uri, kind, name, detail, imageUrl }: TileProps) {
  const { open } = useLibraryNav();
  return (
    <button type="button" onClick={() => open(uri)} className="block min-w-0 cursor-pointer text-left">
      <ThingArt kind={kind} imageUrl={imageUrl} className="aspect-square w-full" />
      <span className="mt-3 block truncate text-[14px] text-white">{name}</span>
      {detail && (
        <span className="block truncate text-[13px] text-[var(--ink-secondary)]">{detail}</span>
      )}
    </button>
  );
}

/** Tiles side by side, as many as fit. `rows` hides what does not fit into that many. */
export function TileGrid({ children }: { rows?: 1 | 2; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-x-6 gap-y-7">
      {children}
    </div>
  );
}
