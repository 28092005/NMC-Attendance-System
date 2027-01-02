import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

export interface ClockTimePickerProps {
  label?: string;
  required?: boolean;
  /** 24h "HH:MM" value (defaults to current time if empty) */
  value: string;
  onChange: (hhmm24: string) => void;
}

const HOURS_12 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const MINUTES_ALL = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

export function getCurrentHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function getCurrentTime12hParts(): { hour12: string; min: string; period: 'AM' | 'PM' } {
  const d = new Date();
  const h24 = d.getHours();
  const period: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return {
    hour12: String(h12).padStart(2, '0'),
    min: String(d.getMinutes()).padStart(2, '0'),
    period
  };
}

export function getTodayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function formatTime12hLabel(hhmm: string): string {
  const p = parse24(hhmm);
  return `${String(p.h12).padStart(2, '0')}:${p.min} ${p.ampm}`;
}

function parse24(hhmm: string): { h12: number; min: string; ampm: 'AM' | 'PM' } {
  const fallback = getCurrentHHMM();
  const safe = /^\d{2}:\d{2}$/.test(hhmm) ? hhmm : fallback;
  const [hStr, mStr] = safe.split(':');
  const h24 = Number(hStr);
  const ampm: 'AM' | 'PM' = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return { h12, min: String(Number(mStr)).padStart(2, '0'), ampm };
}

function to24(h12: number, min: string, ampm: 'AM' | 'PM'): string {
  let h24 = h12 % 12;
  if (ampm === 'PM') h24 += 12;
  return `${String(h24).padStart(2, '0')}:${min.padStart(2, '0')}`;
}

export function ClockTimePicker({ label, required, value, onChange }: ClockTimePickerProps) {
  const [open, setOpen] = useState(false);
  const parsed = parse24(value);
  const [selH, setSelH] = useState(parsed.h12);
  const [selM, setSelM] = useState(parsed.min);
  const [selP, setSelP] = useState<'AM' | 'PM'>(parsed.ampm);

  const openPicker = () => {
    const p = parse24(value);
    setSelH(p.h12);
    setSelM(p.min);
    setSelP(p.ampm);
    setOpen(true);
  };

  const display = `${String(parsed.h12).padStart(2, '0')}:${parsed.min} ${parsed.ampm}`;

  return (
    <View style={{ marginBottom: 10 }}>
      {label ? (
        <Text style={styles.label}>
          {label}
          {required ? <Text style={{ color: '#DC2626' }}> *</Text> : null}
        </Text>
      ) : null}
      <Pressable onPress={openPicker} style={styles.trigger}>
        <Text style={{ fontSize: 15, fontWeight: '800', color: '#0F2747' }}>
          {display}
        </Text>
        <Text style={{ fontSize: 18 }}>🕒</Text>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            <View style={styles.head}>
              <Text style={styles.headTitle}>🕒 Select Time</Text>
              <Text style={styles.preview}>
                {String(selH).padStart(2, '0')}:{selM} {selP}
              </Text>
            </View>

            <View style={styles.cols}>
              <View style={styles.col}>
                <Text style={styles.colTitle}>Hour</Text>
                <ScrollView style={{ maxHeight: 190 }} showsVerticalScrollIndicator={false}>
                  {HOURS_12.map((h) => {
                    const active = selH === h;
                    return (
                      <Pressable key={h} onPress={() => setSelH(h)} style={[styles.opt, active && styles.optActive]}>
                        <Text style={[styles.optTxt, active && styles.optTxtActive]}>{String(h).padStart(2, '0')}</Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>

              <View style={styles.col}>
                <Text style={styles.colTitle}>Minute</Text>
                <ScrollView style={{ maxHeight: 190 }} showsVerticalScrollIndicator={false}>
                  {MINUTES_ALL.map((m) => {
                    const active = selM === m;
                    return (
                      <Pressable key={m} onPress={() => setSelM(m)} style={[styles.opt, active && styles.optActive]}>
                        <Text style={[styles.optTxt, active && styles.optTxtActive]}>{m}</Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>

              <View style={styles.col}>
                <Text style={styles.colTitle}>AM / PM</Text>
                <View style={{ gap: 8, marginTop: 4 }}>
                  {(['AM', 'PM'] as const).map((p) => {
                    const active = selP === p;
                    return (
                      <Pressable key={p} onPress={() => setSelP(p)} style={[styles.opt, active && styles.optActiveAmPm]}>
                        <Text style={[styles.optTxt, active && styles.optTxtActive]}>{p}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            </View>

            <View style={styles.footer}>
              <Pressable onPress={() => setOpen(false)} style={styles.cancelBtn}>
                <Text style={{ fontWeight: '700', color: '#334155' }}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  onChange(to24(selH, selM, selP));
                  setOpen(false);
                }}
                style={styles.doneBtn}
              >
                <Text style={{ fontWeight: '800', color: '#FFFFFF' }}>Set Time</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 12.5, fontWeight: '700', color: '#0F172A', marginBottom: 5 },
  trigger: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    paddingHorizontal: 13,
    paddingVertical: 10,
    backgroundColor: '#FFFFFF',
    minHeight: 44
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  sheet: { width: '100%', maxWidth: 360, backgroundColor: '#FFFFFF', borderRadius: 16, padding: 18 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, borderBottomWidth: 1, borderColor: '#E2E8F0', paddingBottom: 10 },
  headTitle: { fontSize: 16, fontWeight: '900', color: '#0F2747' },
  preview: { fontSize: 15, fontWeight: '900', color: '#0D9488', backgroundColor: '#F0FDFA', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  cols: { flexDirection: 'row', gap: 10 },
  col: { flex: 1 },
  colTitle: { fontSize: 11, fontWeight: '800', color: '#64748B', textAlign: 'center', marginBottom: 6, textTransform: 'uppercase' },
  opt: { paddingVertical: 9, borderRadius: 8, alignItems: 'center', marginBottom: 4, backgroundColor: '#F8FAFC', borderWidth: 1, borderColor: '#E2E8F0' },
  optActive: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  optActiveAmPm: { backgroundColor: '#0D9488', borderColor: '#0D9488' },
  optTxt: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  optTxtActive: { color: '#FFFFFF', fontWeight: '900' },
  footer: { flexDirection: 'row', gap: 8, marginTop: 14, borderTopWidth: 1, borderColor: '#E2E8F0', paddingTop: 12 },
  cancelBtn: { flex: 1, paddingVertical: 11, borderRadius: 9, borderWidth: 1, borderColor: '#CBD5E1', alignItems: 'center' },
  doneBtn: { flex: 1.4, paddingVertical: 11, borderRadius: 9, backgroundColor: '#0D9488', alignItems: 'center' }
});
