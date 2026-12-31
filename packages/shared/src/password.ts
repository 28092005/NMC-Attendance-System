export const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  'pass@123',
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty',
  'qwerty123',
  'admin',
  'admin123',
  'admin@123',
  'welcome1',
  'welcome123',
  'letmein',
  'letmein1',
  'iloveyou',
  'india123',
  'school123',
  'college123',
  'changeme',
  'temp1234',
  'abc12345'
]);

export interface PasswordCheck {
  id: string;
  label: string;
  met: boolean;
}

export interface PasswordStrengthResult {
  score: 0 | 1 | 2 | 3 | 4;
  level: 'Weak' | 'Fair' | 'Strong';
  ok: boolean;
  message?: string;
  checks: PasswordCheck[];
}

export function evaluatePasswordStrength(
  password: string,
  opts?: { currentPassword?: string; minLength?: number }
): PasswordStrengthResult {
  const minLength = opts?.minLength ?? 8;
  const pwd = String(password ?? '');
  const lower = pwd.toLowerCase();

  const hasMinLen = pwd.length >= minLength;
  const hasUpper = /[A-Z]/.test(pwd);
  const hasLower = /[a-z]/.test(pwd);
  const hasNumber = /\d/.test(pwd);
  const hasSpecial = /[^A-Za-z0-9]/.test(pwd);
  const notCommon = pwd.length > 0 && !COMMON_WEAK_PASSWORDS.has(lower);
  const notReused = !opts?.currentPassword || pwd.length === 0 || pwd !== opts.currentPassword;

  const checks: PasswordCheck[] = [
    { id: 'len', label: `At least ${minLength} characters (12+ recommended)`, met: hasMinLen },
    { id: 'case', label: 'Uppercase & lowercase letters (A-Z, a-z)', met: hasUpper && hasLower },
    { id: 'num', label: 'At least one number (0-9)', met: hasNumber },
    { id: 'special', label: 'At least one special symbol (!@#$%^&*)', met: hasSpecial },
    { id: 'common', label: 'Not a common / breached password', met: notCommon }
  ];
  if (opts?.currentPassword) {
    checks.push({ id: 'reuse', label: 'Different from current password', met: notReused });
  }

  let rawScore = 0;
  if (hasMinLen) rawScore += 1;
  if (hasUpper && hasLower) rawScore += 1;
  if (hasNumber) rawScore += 1;
  if (hasSpecial) rawScore += 1;
  if (pwd.length >= 12) rawScore += 1;
  if (!notCommon || !notReused) rawScore = Math.min(rawScore, 1);

  const score = Math.min(4, Math.max(0, rawScore)) as 0 | 1 | 2 | 3 | 4;
  const level: 'Weak' | 'Fair' | 'Strong' =
    score >= 4 ? 'Strong' : score >= 2 ? 'Fair' : 'Weak';

  let message: string | undefined;
  if (!hasMinLen) {
    message = `Password must be at least ${minLength} characters long.`;
  } else if (!notCommon) {
    message = 'This password is too common / weak. Choose a stronger password.';
  } else if (!notReused) {
    message = 'New password must be different from your current password.';
  } else if (!hasUpper || !hasLower || !hasNumber) {
    message = 'Password must include uppercase, lowercase letters, and at least one number.';
  } else if (!hasSpecial && pwd.length < 12) {
    message = 'Add a special character (!@#$...) or use 12+ characters for a stronger password.';
  }

  const ok = hasMinLen && hasUpper && hasLower && hasNumber && notCommon && notReused && (hasSpecial || pwd.length >= 12);
  return { score, level, ok, message: ok ? undefined : message, checks };
}
