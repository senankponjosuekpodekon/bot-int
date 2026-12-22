import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Session state. The JWTs live in httpOnly cookies set by the API: they are never readable by JavaScript
 * (so an XSS cannot exfiltrate them) and are not stored here. Only non-sensitive identity is kept.
 */
type AuthIdentity = {
  userId: string;
  tenantId: string;
  role?: string | null;
};

interface AuthState {
  userId: string | null;
  tenantId: string | null;
  role: string | null;
  setAuth: (_: AuthIdentity) => void;
  logout: () => void;
  isAuthenticated: () => boolean;
}

const clearLegacyTokens = () => {
  try {
    localStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
  } catch {
    // storage unavailable
  }
};

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      userId: null,
      tenantId: null,
      role: null,
      setAuth: ({ userId, tenantId, role }: AuthIdentity) => {
        clearLegacyTokens();
        set({ userId, tenantId, role: role ?? null });
      },
      logout: () => {
        clearLegacyTokens();
        set({ userId: null, tenantId: null, role: null });
      },
      isAuthenticated: () => !!get().userId,
    }),
    {
      name: 'auth-storage',
      version: 2,
      // v1 persisted accessToken/refreshToken: drop them (they are migrated once in lib/api.ts).
      partialize: (s) => ({ userId: s.userId, tenantId: s.tenantId, role: s.role }),
      migrate: (persisted: any) => ({
        userId: persisted?.userId ?? null,
        tenantId: persisted?.tenantId ?? null,
        role: null,
      }),
    },
  ),
);
