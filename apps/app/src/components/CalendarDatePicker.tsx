import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme } from '@/theme/ThemeContext';

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
] as const;

const DAY_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseIsoDate(iso?: string): { year: number; month: number; day: number } | null {
  if (!iso) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y, m, d] = iso.split('-').map(Number);
    if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
    return { year: y, month: m - 1, day: d };
  }
  if (/^\d{2}-\d{2}-\d{4}$/.test(iso)) {
    const [d, m, y] = iso.split('-').map(Number);
    if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
    return { year: y, month: m - 1, day: d };
  }
  return null;
}

function formatReadable(iso?: string, format: 'readable' | 'dd-mm-yyyy' = 'readable'): string {
  const p = parseIsoDate(iso);
  if (!p) return '';
  if (format === 'dd-mm-yyyy') return `${pad2(p.day)}-${pad2(p.month + 1)}-${p.year}`;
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
  displayFormat = 'readable',
  minYear,
  maxYear,
  maxDate,
  allowManualTyping = false,
  testID
}: {
  label: string;
  value: string;
  onChange: (isoDate: string) => void;
  required?: boolean;
  error?: string;
  helper?: string;
  placeholder?: string;
  displayFormat?: 'readable' | 'dd-mm-yyyy';
  minYear?: number;
  maxYear?: number;
  maxDate?: string;
  allowManualTyping?: boolean;
  testID?: string;
}) {
  const { theme } = useTheme();
  const parsed = parseIsoDate(value);
  const now = new Date();
  const todayIso = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const effMinYear = minYear ?? (displayFormat === 'dd-mm-yyyy' ? 1940 : 2020);
  const maxParsed = parseIsoDate(maxDate);
  const effMaxYear = maxYear ?? (maxParsed ? maxParsed.year : displayFormat === 'dd-mm-yyyy' ? now.getFullYear() : 2040);
  const yearOptions = useMemo(() => {
    const arr: number[] = [];
    for (let y = effMaxYear; y >= effMinYear; y--) arr.push(y);
    return displayFormat === 'dd-mm-yyyy' ? arr : [...arr].reverse();
  }, [effMinYear, effMaxYear, displayFormat]);

  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(parsed?.year ?? Math.min(now.getFullYear(), effMaxYear));
  const [viewMonth, setViewMonth] = useState(parsed?.month ?? now.getMonth());
  const [mode, setMode] = useState<'days' | 'months' | 'years'>('days');
  const [draftText, setDraftText] = useState(() => formatReadable(value, 'dd-mm-yyyy'));
  const [localErr, setLocalErr] = useState<string | null>(null);

  useEffect(() => {
    setDraftText(formatReadable(value, 'dd-mm-yyyy'));
    if (!value) setLocalErr(null);
  }, [value]);

  const openPicker = () => {
    const p = parseIsoDate(value);
    const defaultYr = p?.year ?? Math.min(now.getFullYear(), effMaxYear);
    setViewYear(Math.max(effMinYear, Math.min(effMaxYear, defaultYr)));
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

  const weekRows = useMemo(() => {
    const rows: Array<Array<number | null>> = [];
    for (let i = 0; i < daysGrid.length; i += 7) {
      rows.push(daysGrid.slice(i, i + 7));
    }
    return rows;
  }, [daysGrid]);

  const monthRows = useMemo(() => {
    const rows: number[][] = [];
    for (let i = 0; i < MONTH_NAMES.length; i += 3) {
      rows.push([i, i + 1, i + 2]);
    }
    return rows;
  }, []);

  const yearRows = useMemo(() => {
    const rows: Array<Array<number | null>> = [];
    for (let i = 0; i < yearOptions.length; i += 3) {
      rows.push([
        yearOptions[i] ?? null,
        yearOptions[i + 1] ?? null,
        yearOptions[i + 2] ?? null
      ]);
    }
    return rows;
  }, [yearOptions]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => Math.max(effMinYear, y - 1));
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => Math.min(effMaxYear, y + 1));
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const selectDay = (d: number) => {
    const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
    if (maxDate && iso > maxDate) return;
    setLocalErr(null);
    onChange(iso);
    setOpen(false);
  };

  const selectToday = () => {
    if (maxDate && todayIso > maxDate) return;
    setLocalErr(null);
    onChange(todayIso);
    setOpen(false);
  };

  const handleManualInput = (raw: string) => {
    const digits = raw.replace(/\D/g, '').slice(0, 8);
    let formatted = digits;
    if (digits.length > 4) formatted = `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`;
    else if (digits.length > 2) formatted = `${digits.slice(0, 2)}-${digits.slice(2)}`;
    setDraftText(formatted);
    if (digits.length === 0) {
      setLocalErr(null);
      onChange('');
      return;
    }
    if (digits.length < 8) {
      setLocalErr('Type full DD-MM-YYYY (e.g. 15-05-2011) or tap 📅');
      return;
    }
    const day = Number(digits.slice(0, 2));
    const month = Number(digits.slice(2, 4));
    const year = Number(digits.slice(4, 8));
    if (year < effMinYear || year > effMaxYear || month < 1 || month > 12 || day < 1 || day > 31) {
      setLocalErr(`Enter a valid date between ${effMinYear} and ${effMaxYear}.`);
      return;
    }
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
      setLocalErr('Invalid calendar day for selected month.');
      return;
    }
    const iso = `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
    if (maxDate && iso > maxDate) {
      setLocalErr('Future dates are not allowed.');
      return;
    }
    setLocalErr(null);
    onChange(iso);
  };

  const effectiveErr = error || localErr || undefined;
  const canUseToday = !maxDate || todayIso <= maxDate;

  return (
    <View style={styles.fieldWrap}>
      {label ? (
        <Text style={[styles.label, { color: theme.text }]}>
          {label}
          {required ? <Text style={{ color: theme.danger, fontWeight: '800' }}> *</Text> : null}
        </Text>
      ) : null}

      {allowManualTyping || displayFormat === 'dd-mm-yyyy' ? (
        <View
          style={[
            styles.trigger,
            {
              borderColor: effectiveErr ? theme.danger : theme.border,
              borderWidth: effectiveErr ? 1.5 : 1,
              backgroundColor: effectiveErr ? '#FEF2F2' : '#FFFFFF'
            }
          ]}
        >
          <TextInput
            testID={testID}
            value={draftText}
            onChangeText={handleManualInput}
            placeholder={placeholder === 'Tap calendar to select date' ? 'DD-MM-YYYY' : placeholder}
            placeholderTextColor="#94A3B8"
            keyboardType="numeric"
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 15,
              color: theme.text,
              fontWeight: '600',
              paddingVertical: 10
            }}
          />
          <Pressable onPress={openPicker} style={[styles.iconBox, { backgroundColor: `${theme.accent}18` }]}>
            <Text style={{ fontSize: 17 }}>📅</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable
          testID={testID}
          onPress={openPicker}
          style={[
            styles.trigger,
            {
              borderColor: effectiveErr ? theme.danger : theme.border,
              borderWidth: effectiveErr ? 1.5 : 1,
              backgroundColor: effectiveErr ? '#FEF2F2' : '#FFFFFF'
            }
          ]}
        >
          <Text style={{ flex: 1, fontSize: 15, color: value ? theme.text : '#94A3B8', fontWeight: value ? '600' : '400' }}>
            {value ? formatReadable(value, displayFormat) : placeholder}
          </Text>
          <View style={[styles.iconBox, { backgroundColor: `${theme.accent}18` }]}>
            <Text style={{ fontSize: 17 }}>📅</Text>
          </View>
        </Pressable>
      )}

      {effectiveErr ? (
        <Text style={[styles.errorText, { color: theme.danger }]}>{effectiveErr}</Text>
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
              <View style={styles.choiceList}>
                {monthRows.map((row, rIdx) => (
                  <View key={`mr-${rIdx}`} style={styles.choiceRow}>
                    {row.map((idx) => {
                      const active = idx === viewMonth;
                      return (
                        <Pressable
                          key={MONTH_NAMES[idx]}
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
                            {MONTH_NAMES[idx].slice(0, 3)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ))}
              </View>
            ) : mode === 'years' ? (
              <ScrollView style={{ maxHeight: 240 }} showsVerticalScrollIndicator>
                <View style={styles.choiceList}>
                  {yearRows.map((row, rIdx) => (
                    <View key={`yr-${rIdx}`} style={styles.choiceRow}>
                      {row.map((yr, cIdx) =>
                        yr === null ? (
                          <View key={`ye-${rIdx}-${cIdx}`} style={[styles.choiceCell, { opacity: 0, borderWidth: 0, backgroundColor: 'transparent' }]} />
                        ) : (
                          <Pressable
                            key={yr}
                            onPress={() => {
                              setViewYear(yr);
                              setMode('days');
                            }}
                            style={[
                              styles.choiceCell,
                              yr === viewYear && { backgroundColor: '#0F2747', borderColor: '#0F2747' }
                            ]}
                          >
                            <Text style={{ fontWeight: '700', fontSize: 13, color: yr === viewYear ? '#FFFFFF' : '#0F172A' }}>
                              {yr}
                            </Text>
                          </Pressable>
                        )
                      )}
                    </View>
                  ))}
                </View>
              </ScrollView>
            ) : (
              <>
                <View style={styles.weekRow}>
                  {DAY_HEADERS.map((dh) => (
                    <View key={dh} style={styles.dayCell}>
                      <Text style={styles.weekHdr}>{dh}</Text>
                    </View>
                  ))}
                </View>

                <View style={styles.daysRowsWrap}>
                  {weekRows.map((week, wIdx) => (
                    <View key={`wk-${wIdx}`} style={styles.weekRow}>
                      {week.map((d, cIdx) => {
                        if (d === null) {
                          return <View key={`e-${wIdx}-${cIdx}`} style={styles.dayCell} />;
                        }
                        const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(d)}`;
                        const isDisabled = Boolean(maxDate && iso > maxDate);
                        const isSelected = iso === (parseIsoDate(value) ? `${parseIsoDate(value)!.year}-${pad2(parseIsoDate(value)!.month + 1)}-${pad2(parseIsoDate(value)!.day)}` : '');
                        const isToday = iso === todayIso;
                        return (
                          <Pressable
                            key={iso}
                            disabled={isDisabled}
                            onPress={() => selectDay(d)}
                            style={[
                              styles.dayCell,
                              isToday && !isSelected && styles.todayCell,
                              isSelected && styles.selectedCell,
                              isDisabled && { opacity: 0.3 }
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
                  ))}
                </View>
              </>
            )}

            <View style={styles.calFooter}>
              <Pressable onPress={() => { onChange(''); setLocalErr(null); setOpen(false); }} style={styles.footBtn}>
                <Text style={{ color: '#64748B', fontWeight: '700', fontSize: 13 }}>Clear</Text>
              </Pressable>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {canUseToday ? (
                  <Pressable onPress={selectToday} style={[styles.footBtn, { backgroundColor: '#F0FDFA', borderColor: '#0D9488' }]}>
                    <Text style={{ color: '#0F766E', fontWeight: '800', fontSize: 13 }}>Today</Text>
                  </Pressable>
                ) : null}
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
  fieldWrap: { marginBottom: 14, width: '100%' },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 6 },
  trigger: {
    height: 48,
    borderRadius: 8,
    paddingLeft: 12,
    paddingRight: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0
  },
  iconBox: { width: 34, height: 34, borderRadius: 6, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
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
    maxWidth: 344,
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
  weekRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  daysRowsWrap: { gap: 4 },
  weekHdr: { textAlign: 'center', fontSize: 11, fontWeight: '800', color: '#64748B' },
  dayCell: { flex: 1, minWidth: 0, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  todayCell: { borderWidth: 1.5, borderColor: '#0D9488', backgroundColor: '#F0FDFA' },
  selectedCell: { backgroundColor: '#0F2747' },
  choiceList: { gap: 8, paddingVertical: 6 },
  choiceRow: { flexDirection: 'row', gap: 8 },
  choiceCell: { flex: 1, minWidth: 0, paddingVertical: 11, borderRadius: 8, borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center', backgroundColor: '#F8FAFC' },
  calFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, paddingTop: 10, borderTopWidth: 1, borderColor: '#E2E8F0' },
  footBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 7, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' }
});
