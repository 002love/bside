import { BrandMark } from '@/components/BrandMark';
import { CrossfadeImage } from '@/components/CrossfadeImage';

/** A cover on the label of a record. */
export function CoverLabel({ imageUrl }: { imageUrl: string | null }) {
  return (
    <CrossfadeImage
      src={imageUrl}
      alt=""
      imageSize="thumb"
      fallback={
        <span className="flex h-full w-full items-start justify-center bg-[#1b1b21] pt-[11%]">
          <BrandMark className="h-[26%] w-[26%]" />
        </span>
      }
    />
  );
}
