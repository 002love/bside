import { FansSection } from '@/components/library/FansSection';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { RimFaces } from '@/components/library/Sleeve';
import { useFans, type Audience } from '@/components/library/useFans';
import { playingNow } from '@/components/library/words';

/** Friends who listen, on the rim of the record. */
export function RimFans({ audience }: { audience: Audience }) {
  const { open } = useLibraryNav();
  return <RimFaces fans={useFans(audience)} onOpen={open} />;
}

/** The same friends in a list with what they play most of it. Nothing without any. */
export function ThingFans({
  audience,
  few,
  isWide,
  className,
}: {
  audience: Audience;
  few?: number;
  isWide?: boolean;
  className?: string;
}) {
  const fans = useFans(audience);
  return (
    fans.length > 0 && <FansSection fans={fans} few={few} isWide={isWide} className={className} />
  );
}

type Sentence = string | false | null | undefined;

/** Sentences about a thing, with the one that says who plays it right now in its place. */
export function PlayingNowLine({
  audience,
  before = [],
  otherwise,
  after = [],
}: {
  audience: Audience | null;
  before?: readonly Sentence[];
  /** Stands there while nobody plays it. */
  otherwise?: Sentence;
  after?: readonly Sentence[];
}) {
  const names = useFans(audience)
    .filter((fan) => fan.live)
    .map((fan) => fan.name);
  const now = audience && playingNow(names, audience.thing.kind);
  return [...before, now ?? otherwise, ...after].filter(Boolean).join(' ');
}
