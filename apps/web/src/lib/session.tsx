import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { z } from 'zod';
import { Role } from '@mr/shared';
import { api } from './api';

const SessionUserSchema = z.object({
  employeeId: z.uuid(),
  role: Role,
  fullName: z.string().min(1),
});

export type SessionUser = z.infer<typeof SessionUserSchema>;

interface SessionValue {
  user: SessionUser | null;
  loading: boolean;
  signIn: (user: SessionUser) => void;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);
const LOGOUT_KEY = 'mr:logout-at';

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    api('/auth/me', SessionUserSchema)
      .then((me) => {
        if (active) setUser(me);
      })
      .catch(() => {
        // Any failure leaves the user signed out rather than pretending.
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    function onUnauthorized() {
      setUser(null);
    }
    function onStorage(event: StorageEvent) {
      if (event.key === LOGOUT_KEY && event.newValue) setUser(null);
    }
    window.addEventListener('mr:unauthorized', onUnauthorized);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('mr:unauthorized', onUnauthorized);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const signIn = useCallback((next: SessionUser) => setUser(next), []);

  const signOut = useCallback(async () => {
    await api('/auth/logout', z.void(), { method: 'POST' }).catch(() => undefined);
    setUser(null);
    try {
      window.localStorage.setItem(LOGOUT_KEY, String(Date.now()));
    } catch {
      // Ignore storage failures (private mode / disabled storage).
    }
  }, []);

  const value = useMemo<SessionValue>(
    () => ({ user, loading, signIn, signOut }),
    [user, loading, signIn, signOut],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
