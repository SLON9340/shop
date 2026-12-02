import { describe, expect, it } from 'vitest';
import { computeInitDataHash, InitDataError, signInitData, validateInitData } from '../src/telegram/initData.js';

const TOKEN = '123456:TEST_TOKEN_NOT_REAL';
const now = new Date('2026-12-01T12:00:00Z');
const authDate = String(Math.floor(now.getTime() / 1000) - 60);
const user = JSON.stringify({ id: 42, first_name: 'Тест', username: 'tester' });

describe('validateInitData', () => {
  it('принимает корректно подписанные данные', () => {
    const init = signInitData({ auth_date: authDate, user, query_id: 'q1' }, TOKEN);
    const r = validateInitData(init, TOKEN, { maxAgeSec: 3600, now });
    expect(r.user?.id).toBe(42);
    expect(r.queryId).toBe('q1');
  });

  it('учитывает поле signature в строке проверки (исключается только hash)', () => {
    const init = signInitData({ auth_date: authDate, user, signature: 'abc' }, TOKEN);
    expect(() => validateInitData(init, TOKEN, { maxAgeSec: 3600, now })).not.toThrow();
    const tampered = init.replace('signature=abc', 'signature=abd');
    expect(() => validateInitData(tampered, TOKEN, { maxAgeSec: 3600, now })).toThrow(InitDataError);
  });

  it('совпадает с эталонным расчётом по схеме Telegram', () => {
    // Независимый расчёт: secret = HMAC_SHA256("WebAppData", token); hash = HMAC_SHA256(secret, dcs)
    const dcs = `auth_date=${authDate}\nuser=${user}`;
    const init = new URLSearchParams({ user, auth_date: authDate, hash: computeInitDataHash(dcs, TOKEN) }).toString();
    expect(validateInitData(init, TOKEN, { maxAgeSec: 3600, now }).user?.username).toBe('tester');
  });

  it('отклоняет подмену пользователя', () => {
    const init = signInitData({ auth_date: authDate, user }, TOKEN);
    const forged = init.replace(encodeURIComponent('"id":42'), encodeURIComponent('"id":1'));
    expect(forged).not.toBe(init);
    expect(() => validateInitData(forged, TOKEN, { maxAgeSec: 3600, now })).toThrow(/Подпись/);
  });

  it('отклоняет подпись другим токеном', () => {
    const init = signInitData({ auth_date: authDate, user }, '999:OTHER');
    expect(() => validateInitData(init, TOKEN, { maxAgeSec: 3600, now })).toThrow(InitDataError);
  });

  it('отклоняет устаревшие данные', () => {
    const old = String(Math.floor(now.getTime() / 1000) - 7200);
    const init = signInitData({ auth_date: old, user }, TOKEN);
    expect(() => validateInitData(init, TOKEN, { maxAgeSec: 3600, now })).toThrow(/устарели/);
  });

  it('отклоняет данные без hash', () => {
    expect(() => validateInitData(`auth_date=${authDate}`, TOKEN, { maxAgeSec: 3600, now })).toThrow(InitDataError);
  });
});
