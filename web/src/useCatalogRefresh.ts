import { useEffect } from 'react';

/** Обновляем акционные цены на открытой витрине и при возврате в Mini App. */
export function useCatalogRefresh(refresh: () => void) {
  useEffect(() => {
    const refreshVisible = () => { if (!document.hidden) refresh(); };
    const timer = setInterval(refreshVisible, 30000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [refresh]);
}
