import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Product } from './types';

/** Корзина хранится на устройстве. Цены и остатки всегда перепроверяются сервером. */
export interface CartItem {
  productId: number;
  quantity: number;
  title: string;
  priceKopecks: number;
  imageUrl: string | null;
  platform: Product['platform'];
  generation: Product['generation'];
  /** Последний известный остаток — для ограничения кнопки «+». */
  stock: number;
}

interface CartCtx {
  items: CartItem[];
  count: number;
  totalKopecks: number;
  add(p: Product, qty?: number): void;
  setQuantity(productId: number, qty: number): void;
  remove(productId: number): void;
  syncStock(productId: number, stock: number, priceKopecks?: number): void;
  clear(): void;
  quantityOf(productId: number): number;
}

const KEY = 'cart:v1';
const Ctx = createContext<CartCtx | null>(null);

function load(): CartItem[] {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as CartItem[]) : [];
    return Array.isArray(parsed)
      ? parsed.filter((i) => Number.isInteger(i.productId) && Number.isInteger(i.quantity) && i.quantity > 0)
      : [];
  } catch {
    return [];
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>(load);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
    } catch {
      /* хранилище недоступно — корзина живёт до закрытия */
    }
  }, [items]);

  const add = useCallback((p: Product, qty = 1) => {
    setItems((prev) => {
      const existing = prev.find((i) => i.productId === p.id);
      if (existing) {
        return prev.map((i) =>
          i.productId === p.id ? { ...i, quantity: Math.min(i.quantity + qty, p.stock), stock: p.stock, priceKopecks: p.priceKopecks } : i,
        );
      }
      if (p.stock <= 0) return prev;
      return [
        ...prev,
        {
          productId: p.id,
          quantity: Math.min(qty, p.stock),
          title: p.title,
          priceKopecks: p.priceKopecks,
          imageUrl: p.imageUrl,
          platform: p.platform,
          generation: p.generation,
          stock: p.stock,
        },
      ];
    });
  }, []);

  const setQuantity = useCallback((productId: number, qty: number) => {
    setItems((prev) =>
      qty <= 0 ? prev.filter((i) => i.productId !== productId) : prev.map((i) => (i.productId === productId ? { ...i, quantity: Math.min(qty, 99) } : i)),
    );
  }, []);

  const remove = useCallback((productId: number) => setItems((prev) => prev.filter((i) => i.productId !== productId)), []);

  const syncStock = useCallback((productId: number, stock: number, priceKopecks?: number) => {
    setItems((prev) =>
      prev.map((i) =>
        i.productId === productId && (i.stock !== stock || (priceKopecks !== undefined && i.priceKopecks !== priceKopecks))
          ? { ...i, stock, priceKopecks: priceKopecks ?? i.priceKopecks }
          : i,
      ),
    );
  }, []);

  const clear = useCallback(() => setItems([]), []);

  const value = useMemo<CartCtx>(
    () => ({
      items,
      count: items.reduce((s, i) => s + i.quantity, 0),
      totalKopecks: items.reduce((s, i) => s + i.quantity * i.priceKopecks, 0),
      add,
      setQuantity,
      remove,
      syncStock,
      clear,
      quantityOf: (id) => items.find((i) => i.productId === id)?.quantity ?? 0,
    }),
    [items, add, setQuantity, remove, syncStock, clear],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCart(): CartCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useCart вне CartProvider');
  return ctx;
}
