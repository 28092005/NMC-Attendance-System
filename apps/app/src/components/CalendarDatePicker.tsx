import React, { useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/theme/ThemeContext';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
] as const;

const DAY_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

const YEAR_OPTIONS = Array.from({ length: 21 }, (_, i) => 2020 + i); // 2020 - 2040

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseIsoDate(iso?: string): { year: number; month: number; day: number } | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { year: y, month: m - 1, day: d };
}

function formatReadable(iso?: string): string {
  const p = parseIsoDate(iso);
  if (!p) return '';
  return `${pad2(p.day)} ${MONTH_NAMES[p.month].slice(0, 3)} ${p.year}`;
}

export function CalendarDatePickerField({
  label,
  value,
  onChange,
  required,
  error,
  helper,
  placeholder = 'Tap calendar to select date',
  testID
}: {
  label: string;
  value: string;
  onChange: (isoDate: string) => void;
  required?: boolean;
  error?: string;
  helper?: string;
  placeholder?: string;
  testID?: string;
}) {
  const { theme } = useTheme();
  const parsed = parseIsoDate(value);
  const now = new Date();
  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(parsed?.year ?? now.getFullYear());
  const [viewMonth, setViewMonth] = useState(parsed?.month ?? now.getMonth());
  const [mode, setMode] = useState<'days' | 'months' | 'years'>('days');

  const openPicker = () => {
    const p = parseIsoDate(value);
    setViewYear(p?.year ?? now.getFullYear());
    setViewMonth(p?.month ?? now.getMonth());
    setMode('days');
    setOpen(true);
  };

  const daysGrid = useMemo(() => {
    const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
    const totalDays = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<number | null> = [];
    for (let i = 0; i < firstWeekday; i++) cells.push(null);
    for (let d = 1; d <= totalDays; d++) cells.push(d);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [viewYear, viewMonth]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => Math.max(2020, y - 1));
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => Math.min(2040, y + 1));
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const selectDay = (d: number) => {
    onChange(`${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`);
    setOpen(false);
  };

  const selectToday = () => {
    const t = new Date();
    onChange(`${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`);
    setOpen(false);
  };

  const todayIso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

  return (
    <View style={styles.fieldWrap}>
      {label ? (
        <Text style={[styles.label, { color: theme.text }]}>
          {label}
          {required ? <Text style={{ color: theme.danger, fontWeight: '800' }}> *</Text> : null}
        </Text>
      ) : null}

      <Pressable
        testID={testID}
        onPress={openPicker}
        style={[
          styles.trigger,
          {
            borderColor: error ? theme.danger : theme.border,
            borderWidth: error ? 1.5 : 1,
            backgroundColor: error ? '#FEF2F2' : '#FFFFFF'
          }
        ]}
      >
        <Text style={{ flex: 1, fontSize: 15, color: value ? theme.text : '#94A3B8', fontWeight: value ? '600' : '400' }}>
          {value ? formatReadable(value) : placeholder}
        </Text>
        <View style={[styles.iconBox, { backgroundColor: `${theme.accent}18` }]}>
          <Text style={{ fontSize: 17 }}>📅</Text>
        </View>
      </Pressable>

      {error ? (
        <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text>
      ) : helper ? (
        <Text style={[styles.helper, { color: theme.mutedText }]}>{helper}</Text>
      ) : null}

      <Modal
        transparent
        visible={open}
        animationType="fade"
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)} />
          <View style={styles.popup}>
            {/* Header: Month / Year selectors + Prev/Next */}
            <View style={styles.calHeader}>
              <Pressable onPress={goPrevMonth} style={styles.navBtn}>
                <Text style={styles.navBtnTxt}>‹</Text>
              </Pressable>

              <View style={{ flexDirection: 'row', gap: 6, flex: 1, justifyContent: 'center' }}>
                <Pressable
                  onPress={() => setMode(mode === 'months' ? 'days' : 'months')}
                  style={[styles.selChip, mode === 'months' && { backgroundColor: '#0D9488' }]}
                >
                  <Text style={[styles.selChipTxt, mode === 'months' && { color: '#FFFFFF' }]}>
                    {MONTH_NAMES[viewMonth]} ▾
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setMode(mode === 'years' ? 'days' : 'years')}
                  style={[styles.selChip, mode === 'years' && { backgroundColor: '#0F2747' }]}
                >
                  <Text style={[styles.selChipTxt, mode === 'years' && { color: '#FFFFFF' }]}>
                    {viewYear} ▾
                  </Text>
                </Pressable>
              </View>

              <Pressable onPress={goNextMonth} style={styles.navBtn}>
                <Text style={styles.navBtnTxt}>›</Text>
              </Pressable>
            </View>

            {/* Months selector view */}
            {mode === 'months' ? (
              <View style={styles.choiceGrid}>
                {MONTH_NAMES.map((mName, idx) => {
                  const active = idx === viewMonth;
                  return (
                    <Pressable
                      key={mName}
                      onPress={() => {
                        setViewMonth(idx);
                        setMode('days');
                      }}
                      style={[
                        styles.choiceCell,
                        active && { backgroundColor: '#0D9488', borderColor: '#0D9488' }
                      ]}
                    >
                      <Text style={{ fontWeight: '700', fontSize: 13, color: active ? '#FFFFFF' : '#0F172A' }}>
                        {mName.slice(0, 3)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : mode === 'years' ? (
              <View style={styles.choiceGrid}>
                {YEAR_OPTIONS.map((yr) => {
                  const active = yr === viewYear;
                  return (
                    <Pressable
                      key={yr}
                      onPress={() => {
                        setViewYear(yr);
                        setMode('days');
                      }}
                      style={[
                        styles.choiceCell,
                        active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }
                      ]}
                    >
                      <Text style={{ fontWeight: '700', fontSize: 13, color: active ? '#FFFFFF' : '#0F172A' }}>
                        {yr}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : (
              <>
                <View style={styles.weekRow}>
                  {DAY_HEADERS.map((dh) => (
                    <Text key={dh} style={styles.weekHdr}>
                      {dh}
                    </Text>
                  ))}
                </View>

                <View style={styles.dayGrid}>
                  {daysGrid.map((d, idx) => {
                    if (d === null) {
                      return <View key={`e-${idx}`} style={styles.dayCell} />;
                    }
                    const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
                    const isSelected = iso === value;
                    const isToday = iso === todayIso;
                    return (
                      <Pressable
                        key={iso}
                        onPress={() => selectDay(d)}
                        style={[
                          styles.dayCell,
                          isToday && !isSelected && styles.todayCell,
                          isSelected && styles.selectedCell
                        ]}
                      >
                        <Text
                          style={{
                            fontSize: 14,
                            fontWeight: isSelected || isToday ? '900' : '600',
                            color: isSelected ? '#FFFFFF' : isToday ? '#0D9488' : '#0F172A'
                          }}
                        >
                          {d}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            )}

            <View style={styles.calFooter}>
              <Pressable onPress={() => { onChange(''); setOpen(false); }} style={styles.footBtn}>
                <Text style={{ color: '#64748B', fontWeight: '700', fontSize: 13 }}>Clear</Text>
              </Pressable>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable onPress={selectToday} style={[styles.footBtn, { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}>
                  <Text style={{ color: '#0F766E', fontWeight: '800', fontSize: 13 }}>Today</Text>
                </Pressable>
                <Pressable onPress={() => setOpen(false)} style={[styles.footBtn, { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}>
                  <Text style={{ color: '#FFFFFF', fontWeight: '800', fontSize: 13 }}>Close</Text>
                </Pressable>
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  fieldWrap: { marginBottom: 14, flex: 1, minWidth: 200 },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 6 },
  trigger: {
    minHeight: 48,
    borderRadius: 8,
    paddingLeft: 12,
    paddingRight: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  iconBox: { width: 36, height: 36, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  helper: { fontSize: 12, marginTop: 4 },
  errorText: { fontSize: 12, marginTop: 4, fontWeight: '600' },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16
  },
  popup: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    padding: 16
  },
  calHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12 },
  navBtn: { width: 34, height: 34, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center' },
  navBtnTxt: { fontSize: 20, fontWeight: '700', color: '#0F2747', lineHeight: 22 },
  selChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#F1F5F9', borderWidth: 1, borderColor: '#CBD5E1' },
  selChipTxt: { fontSize: 13, fontWeight: '800', color: '#0F2747' },
  weekRow: { flexDirection: 'row', marginBottom: 6 },
  weekHdr: { width: '14.2857%' as any, textAlign: 'center', fontSize: 11, fontWeight: '800', color: '#64748B' },
  dayGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  dayCell: { width: '14.2857%' as any, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  todayCell: { borderWidth: 1.5, borderColor: '#0D9488', backgroundColor: '#F0FDFA' },
  selectedCell: { backgroundColor: '#0F2747' },
  choiceGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 6 },
  choiceCell: { width: '30.5%' as any, paddingVertical: 12, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', backgroundColor: '#F8FAFC' },
  calFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderColor: '#E2E8F0' },
  footBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 7, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' }
});
