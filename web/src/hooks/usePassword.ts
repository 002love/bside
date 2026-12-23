import { createContext, useContext } from 'react';
import { NO_PASSWORD, type PasswordStatus } from '@/lib/passwordApi';

export interface PasswordState {
  status: PasswordStatus;
  /** Asks the server again, after the password was set, changed or removed. */
  refresh: () => Promise<void>;
}

export const PasswordContext = createContext<PasswordState>({
  status: NO_PASSWORD,
  refresh: async () => {},
});

export function usePassword(): PasswordState {
  return useContext(PasswordContext);
}
