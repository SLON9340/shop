export const productLabels = {
  "game": "Игры",
  "console": "Консоли",
  "controller": "Геймпады и джойстики",
  "charger": "Зарядные устройства",
  "ssd": "SSD-накопители",
  "accessory": "Другие аксессуары",
  "psn": "Аккаунты PSN",
  "ps_plus": "Подписки PS Plus"
} as const;
export type ProductType = keyof typeof productLabels;

export function isPlayStationService(type: ProductType) {
  return type === 'psn' || type === 'ps_plus';
}
