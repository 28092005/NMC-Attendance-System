import { describe, expect, it } from 'vitest';
import { FIXED_SCAN_COLORS } from '@campus/shared';
import { evaluateEntryTiming, hhmmToMinutes, toLocalDateAndMinutes } from '../src/modules/scanner/engine.js';

describe('Module 3: Scanner Timing Engine & Timezone Logic', () => {
  it('converts UTC timestamp to IST local date, minutes and weekday accurately', () => {
    // 2026-12-27T02:20:00Z = 2026-12-27 07:50 IST (Sunday)
    const res = toLocalDateAndMinutes(new Date('2026-12-27T02:20:00.000Z'), -330);
    expect(res.localDate).toBe('2026-12-27');
    expect(res.localHHMM).toBe(7 * 60 + 50);
    expect(res.weekday).toBe('SUN');
  });

  it('handles day rollover across midnight in IST', () => {
    // 2026-12-26T20:00:00Z = 2026-12-27 01:30 IST
    const res = toLocalDateAndMinutes(new Date('2026-12-26T20:00:00.000Z'), -330);
    expect(res.localDate).toBe('2026-12-27');
    expect(res.localHHMM).toBe(90);
  });

  it('parses HH:MM to minutes with fallback', () => {
    expect(hhmmToMinutes('08:30')).toBe(510);
    expect(hhmmToMinutes('bad', 42)).toBe(42);
  });

  it('marks arrival on or before on_time_cutoff as VALID_ON_TIME (green)', () => {
    const out = evaluateEntryTiming({
      localMinutes: hhmmToMinutes('08:00'),
      onTimeCutoffHHMM: '08:00',
      entryEndHHMM: '08:30',
      gateCloseHHMM: '08:45'
    });
    expect(out.outcome).toBe('VALID_ON_TIME');
    expect(out.color).toBe(FIXED_SCAN_COLORS.valid);
  });

  it('marks arrival after on_time_cutoff up to gate_close as VALID_LATE (green — orange reserved for duplicates)', () => {
    const out = evaluateEntryTiming({
      localMinutes: hhmmToMinutes('08:25'),
      onTimeCutoffHHMM: '08:00',
      entryEndHHMM: '08:30',
      gateCloseHHMM: '08:45'
    });
    expect(out.outcome).toBe('VALID_LATE');
    expect(out.color).toBe(FIXED_SCAN_COLORS.valid);
  });

  it('blocks arrival after gate_close as BLOCKED_GATE_CLOSED (red)', () => {
    const out = evaluateEntryTiming({
      localMinutes: hhmmToMinutes('09:10'),
      onTimeCutoffHHMM: '08:00',
      entryEndHHMM: '08:30',
      gateCloseHHMM: '08:45'
    });
    expect(out.outcome).toBe('BLOCKED_GATE_CLOSED');
    expect(out.color).toBe(FIXED_SCAN_COLORS.blocked);
  });
});
