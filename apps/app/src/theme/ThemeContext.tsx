import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { FIXED_SCAN_COLORS } from '@campus/shared';

export interface ThemePalette {
  primary: string;
  accent: string;
  surface: string;
  card: string;
  border: string;
  text: string;
  mutedText: string;
  danger: string;
  warning: string;
  success: string;
  scanColors: typeof FIXED_SCAN_COLORS;
}

export const DEFAULT_THEME: ThemePalette = {
  primary: '#0F2747',
  accent: '#0D9488',
  surface: '#F8FAFC',
  card: '#FFFFFF',
  border: '#CBD5E1',
  text: '#0F172A',
  mutedText: '#475569',
  danger: '#DC2626',
  warning: '#EA580C',
  success: '#16A34A',
  scanColors: FIXED_SCAN_COLORS
};

interface ThemeCtxValue {
  theme: ThemePalette;
  applyBranding: (b: {
    primary_color?: string;
    accent_color?: string;
    surface_color?: string;
    text_color?: string;
  }) => void;
  resetBranding: () => void;
}

const ThemeContext = createContext<ThemeCtxValue>({
  theme: DEFAULT_THEME,
  applyBranding: () => undefined,
  resetBranding: () => undefined
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [overrides, setOverrides] = useState<Partial<ThemePalette>>({});

  // Stable callback with equality check so consumers never re-trigger effects when colours are unchanged
  const applyBranding = useCallback(
    (b: { primary_color?: string; accent_color?: string; surface_color?: string; text_color?: string }) => {
      const next = {
        primary: b.primary_color || DEFAULT_THEME.primary,
        accent: b.accent_color || DEFAULT_THEME.accent,
        surface: b.surface_color || DEFAULT_THEME.surface,
        text: b.text_color || DEFAULT_THEME.text
      };
      setOverrides((prev) => {
        if (
          prev.primary === next.primary &&
          prev.accent === next.accent &&
          prev.surface === next.surface &&
          prev.text === next.text
        ) {
          return prev;
        }
        return next;
      });
    },
    []
  );

  const resetBranding = useCallback(() => {
    setOverrides((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, []);

  const value = useMemo<ThemeCtxValue>(() => {
    const theme: ThemePalette = {
      ...DEFAULT_THEME,
      ...overrides,
      // Scan status colours are ALWAYS fixed for accessibility/safety
      scanColors: FIXED_SCAN_COLORS
    };
    return { theme, applyBranding, resetBranding };
  }, [overrides, applyBranding, resetBranding]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
