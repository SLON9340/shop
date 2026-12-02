export type Platform = 'playstation' | 'switch';
export type Generation = 'PS4' | 'PS5';
export type Condition = 'new' | 'used';
export type OrderStatus = 'new' | 'confirmed' | 'ready' | 'shipped' | 'completed' | 'cancelled';

export interface Product {
  id: number;
  title: string;
  platform: Platform;
  generation: Generation | null;
  genre: { id: number; name: string } | null;
  condition: Condition;
  priceKopecks: number;
  stock: number;
  description: string;
  imageUrl: string | null;
  isActive: boolean;
  isDemo: boolean;
  updatedAt: string;
}

export interface ShopConfig {
  shopName: string;
  shopDescription: string;
  sellerUsername: string;
  currency: 'RUB';
  allowAnonymousOrders: boolean;
  telegramEnabled: boolean;
}

export interface CartLine {
  productId: number;
  title: string;
  requested: number;
  available: number;
  unitPriceKopecks: number;
  imageUrl: string | null;
  problem: null | 'NOT_AVAILABLE' | 'INSUFFICIENT_STOCK';
}

export interface CartCheck {
  ok: boolean;
  lines: CartLine[];
  totalKopecks: number;
}

export interface OrderItem {
  productId: number;
  title: string;
  unitPriceKopecks: number;
  quantity: number;
}

export interface PublicOrder {
  id: number;
  status: OrderStatus;
  totalKopecks: number;
  deliveryMethod: 'pickup' | 'delivery';
  createdAt: string;
  items: OrderItem[];
}

export interface AdminOrder extends PublicOrder {
  customerName: string;
  contact: string;
  deliveryAddress: string | null;
  comment: string;
  updatedAt: string;
  telegram: { id: number; username: string | null } | null;
  history?: { fromStatus: OrderStatus | null; toStatus: OrderStatus; changedBy: string; note: string; createdAt: string }[];
}
