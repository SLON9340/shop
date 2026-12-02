import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import type { ShopConfig } from './types';

interface ShopState {
  config: ShopConfig | null;
  me: { telegramUser: { id: number; firstName: string | null } | null; isAdmin: boolean } | null;
  error: string | null;
}

const Ctx = createContext<ShopState>({ config: null, me: null, error: null });

export function ShopProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ShopState>({ config: null, me: null, error: null });
  useEffect(() => {
    api<ShopConfig>('/api/config')
      .then((config) => setState((s) => ({ ...s, config })))
      .catch((e: Error) => setState((s) => ({ ...s, error: e.message })));
    api<ShopState['me']>('/api/me')
      .then((me) => setState((s) => ({ ...s, me })))
      .catch(() => setState((s) => ({ ...s, me: { telegramUser: null, isAdmin: false } })));
  }, []);
  useEffect(() => {
    if (state.config) document.title = state.config.shopName;
  }, [state.config]);
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

export const useShop = () => useContext(Ctx);
