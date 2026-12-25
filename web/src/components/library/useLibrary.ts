import { useAnswer, type Answer } from '@/components/library/useAnswer';
import { isLibrary, isSaved, LIBRARY_URL, SAVED_URL } from '@/lib/libraryApi';
import type { Library, Saved } from '@/types/library';

/** Own playlists, folders and those of others the account keeps. All who ask share one request. */
export const useLibrary = (): Answer<Library> => useAnswer(LIBRARY_URL, isLibrary);

/** Saved albums and followed artists. */
export const useSaved = (): Answer<Saved> => useAnswer(SAVED_URL, isSaved);
