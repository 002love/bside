import { BrandMark } from '@/components/BrandMark';
import { CrossfadeImage } from '@/components/CrossfadeImage';

/** The cover on a record, which turns while the music plays and stays where it is on a pause. */
export function JamLabel({
  coverUrl,
  isTurning,
}: {
  coverUrl: string | null | undefined;
  isTurning: boolean;
}) {
  return (
    <div
      className="record-label-spin relative h-full w-full"
      style={{ animationPlayState: isTurning ? 'running' : 'paused' }}
    >
      <CrossfadeImage
        src={coverUrl}
        alt=""
        imageSize="full"
        fallback={
          <div className="flex h-full w-full items-start justify-center bg-[#1b1b21] pt-[11%]">
            <BrandMark className="h-[26%] w-[26%]" />
          </div>
        }
      />
    </div>
  );
}
