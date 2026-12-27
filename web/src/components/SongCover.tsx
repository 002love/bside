import { CoverArt } from '@/components/CoverArt';
import { DjCoverArt } from '@/components/DjCoverArt';
import { cn, isDjVoiceClip } from '@/lib/utils';

/** The cover of what plays, as wide as its place. What the DJ says has bside's own. */
export function SongCover({
  uri,
  src,
  alt,
  isSpeaking = false,
  className,
}: {
  uri?: string | null;
  src?: string | null;
  alt: string;
  /** The DJ can be heard right now. */
  isSpeaking?: boolean;
  className?: string;
}) {
  if (isDjVoiceClip(uri)) {
    return <DjCoverArt speaking={isSpeaking} className={cn('aspect-square w-full', className)} />;
  }
  return <CoverArt src={src} alt={alt} size="fluid" className={className} />;
}
