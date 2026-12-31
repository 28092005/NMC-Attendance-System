import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INSTITUTION_SETTINGS,
  evaluateGateEntryTime,
  institutionSettingsPayloadSchema
} from '@campus/shared';

describe('institution_settings validation & boundary rule engine', () => {
  it('accepts valid seed default settings', () => {
    const parsed = institutionSettingsPayloadSchema.safeParse(DEFAULT_INSTITUTION_SETTINGS);
    expect(parsed.success).toBe(true);
  });

  it('rejects out-of-order school timings (on_time_cutoff <= entry_start)', () => {
    const bad = structuredClone(DEFAULT_INSTITUTION_SETTINGS);
    bad.school_timings.entry_start = '08:00';
    bad.school_timings.on_time_cutoff = '07:55';
    const parsed = institutionSettingsPayloadSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
  });

  it('rejects gate_close before entry_end', () => {
    const bad = structuredClone(DEFAULT_INSTITUTION_SETTINGS);
    bad.school_timings.entry_end = '08:40';
    bad.school_timings.gate_close = '08:30';
    const parsed = institutionSettingsPayloadSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
  });

  it('rejects class_roll_time after school_end_exit_start', () => {
    const bad = structuredClone(DEFAULT_INSTITUTION_SETTINGS);
    bad.school_timings.class_roll_time = '16:30';
    bad.school_timings.school_end_exit_start = '16:00';
    const parsed = institutionSettingsPayloadSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
  });

  it('rejects inverted mess meal window', () => {
    const bad = structuredClone(DEFAULT_INSTITUTION_SETTINGS);
    bad.mwallet_mess_rules.lunch_window = { start: '14:30', end: '12:30' };
    const parsed = institutionSettingsPayloadSchema.safeParse(bad);
    expect(parsed.success).toBe(false);
  });

  it('evaluates exact gate entry boundary minutes from config', () => {
    const s = DEFAULT_INSTITUTION_SETTINGS;
    expect(evaluateGateEntryTime(s, '07:29').status).toBe('BLOCKED');
    expect(evaluateGateEntryTime(s, '07:30').status).toBe('VALID');
    expect(evaluateGateEntryTime(s, '08:00').status).toBe('VALID');
    expect(evaluateGateEntryTime(s, '08:01').status).toBe('LATE');
    expect(evaluateGateEntryTime(s, '08:30').status).toBe('LATE');
    expect(evaluateGateEntryTime(s, '08:31').status).toBe('EXTENDED_LATE');
    expect(evaluateGateEntryTime(s, '08:45').status).toBe('EXTENDED_LATE');
    expect(evaluateGateEntryTime(s, '08:46').status).toBe('BLOCKED');
    expect(evaluateGateEntryTime(s, '08:46', { hasSpecialPass: true }).status).toBe('EXTENDED_LATE');
  });

  it('respects configurable holiday scan block', () => {
    expect(evaluateGateEntryTime(DEFAULT_INSTITUTION_SETTINGS, '07:45', { isHoliday: true }).status).toBe(
      'HOLIDAY_CLOSED'
    );
    const allowHoliday = structuredClone(DEFAULT_INSTITUTION_SETTINGS);
    allowHoliday.school_timings.block_scans_on_holidays = false;
    expect(evaluateGateEntryTime(allowHoliday, '07:45', { isHoliday: true }).status).toBe('VALID');
  });

  it('respects BLOCK_IMMEDIATELY_AT_ENTRY_END behavior toggle', () => {
    const cfg = structuredClone(DEFAULT_INSTITUTION_SETTINGS);
    cfg.school_timings.entry_end_behavior = 'BLOCK_IMMEDIATELY_AT_ENTRY_END';
    expect(evaluateGateEntryTime(cfg, '08:35').status).toBe('BLOCKED');
    expect(evaluateGateEntryTime(cfg, '08:35', { hasSpecialPass: true }).status).toBe('EXTENDED_LATE');
  });
});
