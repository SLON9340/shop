import { describe, expect, it } from 'vitest';
import { spineLines } from '../src/services/discSpines.js';

function word(text: string, x: number, y: number, w = 70, h = 30) {
  return { text, boundingBox: { vertices: [{ x, y }, { x: x + w, y: y + h }] } };
}

describe('горизонтальные корешки', () => {
  it('восстанавливает четыре издания по кодам с коробок при ошибках OCR в логотипах и названиях', () => {
    const words = [
      word('PSA.', 42, 24), word('Horizon', 401, 27), word('Zero', 540, 30),
      word('Dawn™', 652, 37), word('Complete', 790, 43), word('Edition', 980, 47),
      word('CUSA102139962267', 1201, 21, 22, 65),
      word('PJA.', 52, 126), word('ITTAKES', 370, 140), word('TWO', 810, 150),
      word('CUSA16746', 1184, 140, 22, 66), word('5124696', 1235, 151),
      word('PJS.', 50, 245), word('NURVEL', 530, 262), word('РОСОМАХА', 658, 262),
      word('PPSA036711000057428', 1210, 262, 25, 68),
      word('PJ4.', 62, 363), word('MEIRO', 416, 371), word('EXODUS', 687, 381),
      word('SS', 1040, 368), word('SILVER', 1107, 384),
      word('CUSA11407', 1158, 382, 18, 54), word('8756857', 1208, 390),
    ];
    const lines = spineLines(words.reverse(), 1280);
    expect(lines.map(l => l.text)).toEqual([
      'PS4 Horizon Zero Dawn Complete Edition', 'PS4 It Takes Two', 'PS5 MARVEL Росомаха', 'PS4 Metro Exodus',
    ]);
    expect(lines[3]?.rawText).toContain('MEIRO');
  });

  it('собирает незнакомые названия по горизонтали с пробелами и сохраняет два экземпляра игры', () => {
    const words = [10, 90].flatMap(y => [
      word('Zero', 480, y + 9), word('Road', 390, y), word('PSA', 50, y - 10),
      word('CUSA', 1120, y), word('34567', 1140, y), word('1234567', 1170, y),
    ]);
    expect(spineLines(words, 1240).map(l => l.text)).toEqual(['PS4 Road Zero', 'PS4 Road Zero']);
  });

  it('не создаёт позиции из одних логотипов и номеров', () => {
    expect(spineLines([word('PJ4.', 56, 24), word('CUSA12345', 1010, 21)], 1200)).toEqual([]);
  });

  it('сохраняет прочитанное название при противоречии со справочником', () => {
    const lines = spineLines([word('Journey', 350, 24), word('CUSA11407', 1010, 24)], 1200);
    expect(lines.map(l => l.text)).toEqual(['PS4 Journey']);
  });
});

it('читает основную строку неизвестного названия перед подзаголовком', () => {
  const words = [
    word('Sky', 300, 20, 75, 35), word('Riders', 391, 20, 100, 35),
    word('Northern', 305, 49, 80, 14), word('Roads', 397, 49, 65, 14),
    word('Deluxe', 702, 22, 110, 30), word('P.J.S.', 40, 20), word('PPSA12345', 1120, 20),
  ];
  expect(spineLines(words, 1280).map(l => l.text)).toEqual(['PS5 Sky Riders Northern Roads Deluxe']);
});
