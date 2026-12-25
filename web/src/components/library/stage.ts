import { createContext, useContext } from 'react';

/** The frame says whether it gives a page so much room that what it is about can take half of it. */
export const StageContext = createContext(false);

/** Then the songs stand next to a large record. Otherwise they are below a smaller one. */
export const useStage = (): boolean => useContext(StageContext);
