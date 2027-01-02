import { useState } from 'react';
import { useLibraryNav } from '@/components/library/LibraryNav';
import { PageLink } from '@/components/library/PageLink';
import { SegmentedControl } from '@/components/ui/segmented';
import { UserAvatar } from '@/components/UserAvatar';
import { buildApiUrl, isArrayOf } from '@/lib/pageRequests';
import type { NamedUri } from '@/types/api';
import { EmptyNote, LoadError, SkeletonRows } from './parts';
import { useScopedResource } from './useScopedResource';

type List = 'followers' | 'following';
const isList = isArrayOf<NamedUri & { image_url?: string | null }>;

export function PublicConnections({ uri, initial }: { uri: string; initial: List }) {
  const [list, setList] = useState(initial);
  const { open } = useLibraryNav();
  const result = useScopedResource({
    owner: uri + list,
    url: buildApiUrl('/api/profiles/public', { uri, list }),
    refreshTick: 0,
    isValid: isList,
  });
  return (
    <section className="space-y-4">
      <SegmentedControl
        aria-label="Public connections"
        value={list}
        onChange={setList}
        options={[
          { value: 'followers', label: 'Followers' },
          { value: 'following', label: 'Following' },
        ]}
      />
      {result.loading ? (
        <SkeletonRows count={4} />
      ) : result.failed ? (
        <LoadError what="connections from Spotify" onRetry={result.retry} />
      ) : result.data?.length ? (
        <ul className="grid gap-3 @2xl/page:grid-cols-2">
          {result.data.map(({ uri, name, image_url }) => (
            <li key={uri} className="min-w-0">
              <PageLink uri={uri} onOpen={open} known={{ name, imageUrl: image_url }}>
                <span className="flex items-center gap-3">
                  <UserAvatar name={name} imageUrl={image_url} size="lg" disableCrossfade />
                  <span className="truncate">{name}</span>
                </span>
              </PageLink>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyNote>No public connections to show.</EmptyNote>
      )}
    </section>
  );
}
