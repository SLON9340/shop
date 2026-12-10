import type { ProductType } from './productTypes';
export type Platform = 'playstation' | 'switch';
export type Generation = 'PS3' | 'PS4' | 'PS5';
export type Condition = 'new' | 'used';
export type OrderStatus = 'new' | 'confirmed' | 'ready' | 'shipped' | 'completed' | 'cancelled';

export interface ConsoleDetails {model:string;storage:string;kit:string;defects:string;warranty:string;photos:string[]}
export interface Product {
  parts?: {title:string;price:number;quantity:number}[];
  sku: string;
  sale?: { priceKopecks: number; percent: number; expires: string; fixed: boolean };
  originalPriceKopecks?: number;
  consoleDetails?: Partial<ConsoleDetails>;
  id: number;
  title: string;
  platform: Platform;
  generation: Generation | null;
  genre: { id: number; name: string } | null;
  productType: ProductType;
  condition: Condition;
  priceKopecks: number;
  stock: number;
  description: string;
  imageUrl: string | null;
  isActive: boolean;
  isDemo: boolean;
  /** Недавно поступил и есть в наличии. */
  isNew: boolean;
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
  promotion: {title:string; discount:number};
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
  discount?: {title:string; subtotal:number; discount:number};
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

/** Товар в админке: дополнительно закупочная цена (покупателям не отдаётся). */
export interface AdminProduct extends Product {
  purchasePriceKopecks: number | null;
  searchKeywords: string;
  arrivedAt: string | null;
}

export type ProductSort = 'default' | 'price_asc' | 'price_desc' | 'new';

export type ReceiptAction = 'add_stock' | 'create' | 'skip';
export type MatchKind = 'alias' | 'exact' | 'similar' | 'none' | 'manual';

export interface ReceiptProductBrief {
  sku: string;
  id: number;
  title: string;
  platform: Platform;
  generation: Generation | null;
  stock: number;
  priceKopecks: number;
  purchasePriceKopecks: number | null;
  imageUrl: string | null;
  isActive: boolean;
}

export interface ReceiptItem {
  sku: string | null;
  id: number;
  position: number;
  rawText: string;
  sourceTitle: string;
  title: string;
  quantity: number;
  unitCostKopecks: number;
  action: ReceiptAction;
  productId: number | null;
  product: ReceiptProductBrief | null;
  suggestedProduct: ReceiptProductBrief | null;
  matchKind: MatchKind;
  platform: Platform | null;
  generation: Generation | null;
  productType: ProductType;
  condition: Condition;
  genreName: string | null;
  salePriceKopecks: number | null;
  imageUrl: string | null;
  publish: boolean;
}

export interface ReceiptHeader {
  id: number;
  status: 'draft' | 'applied';
  source: 'upload' | 'telegram' | 'manual';
  supplierName: string;
  documentNumber: string;
  documentDate: string;
  documentTotalKopecks: number | null;
  originalFilename: string | null;
  hasFile: boolean;
  warnings: string[];
  note: string;
  createdAt: string;
  appliedAt: string | null;
}

export interface Receipt extends ReceiptHeader {
  discPhoto?: boolean;
  items: ReceiptItem[];
}

export interface ReceiptListItem extends ReceiptHeader {
  itemsCount: number;
  units: number;
  totalCostKopecks: number;
}
