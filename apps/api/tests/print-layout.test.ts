import { describe, expect, it } from 'vitest';
import { buildPrintSheetPages, calculateA4Layout } from '@campus/shared';

describe('A4 Print Layout Mode & Duplex Alignment', () => {
  it('handles 0 cards gracefully in all modes', () => {
    for (const mode of ['duplex_same_sheet', 'separate_sheets', 'side_by_side_same_page'] as const) {
      const l = calculateA4Layout(0, 85.6, 54, true, mode);
      expect(l.frontSheets).toBe(0);
      expect(l.backSheets).toBe(0);
      expect(l.totalSheets).toBe(0);
      expect(buildPrintSheetPages([], l.cols, l.rows, true, mode, 'mirror_flip_long_edge')).toEqual([]);
    }
  });

  it('computes dynamic grid capacity for 70x100 mm cards (2x2=4/sheet) and separate_sheets ordering', () => {
    const l = calculateA4Layout(6, 70, 100, true, 'separate_sheets');
    expect(l.cols).toBe(2);
    expect(l.rows).toBe(2);
    expect(l.perSheet).toBe(4);
    expect(l.frontSheets).toBe(2);
    expect(l.backSheets).toBe(2);
    expect(l.totalSheets).toBe(4);

    const cards = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6'];
    const pages = buildPrintSheetPages(cards, l.cols, l.rows, true, 'separate_sheets', 'mirror_flip_long_edge');
    expect(pages.map((p) => p.side)).toEqual(['FRONT', 'FRONT', 'BACK', 'BACK']);
    // Long-edge mirror flips each 2-col row horizontally
    expect(pages[0].slots).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(pages[2].slots).toEqual(['C2', 'C1', 'C4', 'C3']);
    expect(pages[3].slots).toEqual(['C6', 'C5', null, null]);
  });

  it('orders duplex_same_sheet as alternating paired sheets (F1, B1, F2, B2)', () => {
    const l = calculateA4Layout(5, 70, 100, true, 'duplex_same_sheet');
    const pages = buildPrintSheetPages(['A', 'B', 'C', 'D', 'E'], l.cols, l.rows, true, 'duplex_same_sheet', 'mirror_flip_short_edge');
    expect(pages.map((p) => p.side)).toEqual(['FRONT', 'BACK', 'FRONT', 'BACK']);
    // Short-edge mirror flips rows top <-> bottom
    expect(pages[1].slots).toEqual(['C', 'D', 'A', 'B']);
  });

  it('keeps aligned_no_mirror unmirrored', () => {
    const pages = buildPrintSheetPages(['A', 'B', 'C', 'D'], 2, 2, true, 'duplex_same_sheet', 'aligned_no_mirror');
    expect(pages[0].slots).toEqual(['A', 'B', 'C', 'D']);
    expect(pages[1].slots).toEqual(['A', 'B', 'C', 'D']);
  });

  it('packs side_by_side_same_page into fewer single-sided sheets', () => {
    const l = calculateA4Layout(4, 85.6, 54, true, 'side_by_side_same_page');
    expect(l.backSheets).toBe(0);
    expect(l.totalSheets).toBe(l.frontSheets);
    const pages = buildPrintSheetPages(['A', 'B', 'C', 'D'], l.cols, l.rows, true, 'side_by_side_same_page', 'mirror_flip_long_edge');
    expect(pages.every((p) => p.side === 'PAIR')).toBe(true);
  });
});
