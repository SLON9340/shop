export const productTypes = ['game', 'console', 'controller', 'charger', 'ssd', 'accessory', 'psn', 'ps_plus'] as const;
export type ProductType = typeof productTypes[number];

export function inferProductType(title: string): ProductType {
  if (/ps\s*plus|playstation\s*plus|пс\s*плюс/i.test(title)) return 'ps_plus';
  if (/psn|аккаунт.*playstation/i.test(title)) return 'psn';
  if (/заряд|charging|charger/i.test(title)) return 'charger';
  if (/геймпад|джо[йя]?стик|контроллер|dualshock|dualsense|joy.con|gamepad|controller/i.test(title)) return 'controller';
  if (/чехол|подставка|адаптер|кабель|гарнитура|наушники|аксессуар|руль|камера|накладк/i.test(title)) return 'accessory';
  if (/консоль|приставка|console|(?:ps\s*[345]|playstation\s*[345])\s+(?:super\s*)?(?:slim|pro|fat|digital)/i.test(title)) return 'console';
  if (/\b(?:ssd|nvme)\b|твердотельн\S*\s+накопител/i.test(title)) return 'ssd';
  return 'game';
}
