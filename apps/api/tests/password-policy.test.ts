import { describe, expect, it } from 'vitest';
import { evaluatePasswordStrength } from '@campus/shared';

describe('Password Strength Policy', () => {
  it('flags weak/common passwords and blocks reuse', () => {
    expect(evaluatePasswordStrength('123456').ok).toBe(false);
    expect(evaluatePasswordStrength('123456').level).toBe('Weak');
    expect(evaluatePasswordStrength('password').ok).toBe(false);
    expect(evaluatePasswordStrength('password').level).toBe('Weak');
    expect(evaluatePasswordStrength('Strong@123', { currentPassword: 'Strong@123' }).ok).toBe(false);
  });

  it('requires mixed case, digits, and special char or 12+ length', () => {
    expect(evaluatePasswordStrength('abcdefghij').ok).toBe(false);
    expect(evaluatePasswordStrength('Abcdefgh12').ok).toBe(false);
    expect(evaluatePasswordStrength('Abcdefgh1234').ok).toBe(true);
    const strong = evaluatePasswordStrength('Campus@2026!');
    expect(strong.ok).toBe(true);
    expect(strong.level).toBe('Strong');
  });
});
