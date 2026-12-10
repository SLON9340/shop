import { expect, it } from 'vitest';
import { ADMIN_TG_ID, makeApp, tma } from './helpers.js';

it('keeps damaged copies separately filterable, preserves photos and charges the reduced price', async () => {
  const { app, product } = await makeApp();
  const headers = { authorization: tma(ADMIN_TG_ID) };
  const photos = ['/uploads/box.jpg', '/uploads/scratch.webp'];
  const listing = {
    title: 'Игра', productType: 'game', platform: 'playstation', generation: 'PS4',
    condition: 'new', priceKopecks: 150000, originalPriceKopecks: 200000, stock: 1,
    consoleDetails: { defects: 'Трещина на коробке', photos, model: '', storage: '', kit: '', warranty: '' },
  };
  try {
    product('Игра', 3);
    const create = await app.inject({ method: 'POST', url: '/api/admin/products', headers, payload: listing });
    expect(create.statusCode).toBe(201);
    const id = create.json().product.id;
    const list = async () => (await app.inject({ url: '/api/products?clearance=1' })).json().products;
    expect(await list()).toMatchObject([{ id, productType: 'game', originalPriceKopecks: 200000, consoleDetails: { photos } }]);
    const cart = await app.inject({ method: 'POST', url: '/api/cart/check', payload: { items: [{ productId: id, quantity: 1 }] } });
    expect(cart.json().totalKopecks).toBe(150000);
    const edit = (changes: object) => app.inject({ method: 'PUT', url: '/api/admin/products/' + id, headers, payload: { ...listing, ...changes } });
    expect((await edit({ priceKopecks: 200000 })).statusCode).toBe(400);
    expect((await edit({ consoleDetails: { ...listing.consoleDetails, defects: '' } })).statusCode).toBe(400);
    expect((await edit({ originalPriceKopecks: null })).statusCode).toBe(200);
    expect(await list()).toEqual([]);
  } finally {
    await app.close();
  }
});
