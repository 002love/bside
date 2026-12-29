import { useLyrics } from '@/hooks/useLyrics';
import { useSungLine } from '@/hooks/useSungLine';
import { usePlayerContext } from '@/headless';
import { isInstrumentalLine } from '@/lib/lyrics';

export function MiniLyrics() {
  const { track, positionMs, isPlaying, isPaused, isBuffering } = usePlayerContext();
  const { lyrics, loading, error } = useLyrics(track, true);
  const { lines, activeIndex, isSynced } = useSungLine(
    lyrics,
    positionMs,
    isPlaying && !isPaused && !isBuffering,
  );
  const line = lines[activeIndex];
  const text = line && !isInstrumentalLine(line) ? line.text : '♪';
  return (
    <div className="mini-lines" dir={lyrics?.is_rtl ? 'rtl' : 'ltr'}>
      {!lines.length ? (
        <span>{loading ? 'Looking for lyrics…' : error || 'No lyrics for this track'}</span>
      ) : !isSynced ? (
        <div className="h-full overflow-y-auto whitespace-pre-line" data-scroll="">
          {lines.map((l) => l.text).join('\n')}
        </div>
      ) : (
        <>
          <span className="truncate">{lines[activeIndex - 1]?.text}</span>
          <strong
            className="line-clamp-3 text-[21px] leading-[1.13] tracking-tight text-white"
            title={text}
          >
            {text}
          </strong>
          <span className="truncate">{lines[activeIndex + 1]?.text}</span>
        </>
      )}
    </div>
  );
}
