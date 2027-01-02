import React, { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

export interface TypeaheadItem {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  raw?: any;
}

export function TypeaheadSearch({
  label,
  value,
  onChangeText,
  onSelect,
  onFetch,
  onSubmitQuery,
  placeholder = 'Type name or ID...',
  debounceMs = 150
}: {
  label?: string;
  value: string;
  onChangeText: (text: string) => void;
  onSelect: (item: TypeaheadItem) => void;
  onFetch: (query: string, signal: AbortSignal) => Promise<TypeaheadItem[]>;
  onSubmitQuery?: (query: string) => void;
  placeholder?: string;
  debounceMs?: number;
}) {
  const [items, setItems] = useState<TypeaheadItem[]>([]);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const abortRef = useRef<AbortController | null>(null);
  const wrapRef = useRef<View | null>(null);

  // Close dropdown on outside click (web)
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const onDocClick = (e: MouseEvent) => {
      const node = wrapRef.current as unknown as HTMLElement | null;
      if (node && typeof node.contains === 'function' && !node.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  useEffect(() => {
    const q = value.trim();
    if (!q) {
      setItems([]);
      setOpen(false);
      setLoading(false);
      return;
    }

    const timer = setTimeout(async () => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      setOpen(true);
      try {
        const res = await onFetch(q, ctrl.signal);
        if (!ctrl.signal.aborted) {
          const ql = q.toLowerCase();
          const sorted = [...res].sort((a, b) => {
            const at = (a.title || '').toLowerCase();
            const bt = (b.title || '').toLowerCase();
            const ap = at.startsWith(ql) ? 0 : 1;
            const bp = bt.startsWith(ql) ? 0 : 1;
            if (ap !== bp) return ap - bp;
            return at.localeCompare(bt);
          });
          setItems(sorted);
          setActiveIdx(sorted.length > 0 ? 0 : -1);
        }
      } catch {
        if (!ctrl.signal.aborted) {
          setItems([]);
        }
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, debounceMs);

    return () => {
      clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [value, debounceMs, onFetch]);

  const handleSelect = (item: TypeaheadItem) => {
    setOpen(false);
    setActiveIdx(-1);
    onSelect(item);
  };

  const handleKeyPress = (e: any) => {
    const key = e?.nativeEvent?.key;
    if (!open && (key === 'ArrowDown' || key === 'ArrowUp') && items.length > 0) {
      setOpen(true);
      return;
    }
    if (!open) {
      if (key === 'Enter' && onSubmitQuery) {
        e?.preventDefault?.();
        onSubmitQuery(value.trim());
      }
      return;
    }
    if (key === 'ArrowDown') {
      e?.preventDefault?.();
      setActiveIdx((i) => Math.min(items.length - 1, i + 1));
    } else if (key === 'ArrowUp') {
      e?.preventDefault?.();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (key === 'Enter' && activeIdx >= 0 && items[activeIdx]) {
      e?.preventDefault?.();
      handleSelect(items[activeIdx]);
    } else if (key === 'Enter' && onSubmitQuery) {
      e?.preventDefault?.();
      setOpen(false);
      onSubmitQuery(value.trim());
    } else if (key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <View ref={wrapRef} style={[styles.wrap, open && { zIndex: 1000 }]}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <View
        style={[
          styles.inputRow,
          focused && styles.inputRowFocused,
          focused && Platform.OS === 'web'
            ? ({ boxShadow: '0 0 0 3px rgba(13, 148, 136, 0.18)' } as any)
            : null
        ]}
      >
        <TextInput
          value={value}
          onChangeText={(t) => {
            onChangeText(t);
            if (t.trim()) setOpen(true);
          }}
          placeholder={placeholder}
          placeholderTextColor="#94A3B8"
          autoComplete="off"
          onKeyPress={handleKeyPress}
          onFocus={() => {
            setFocused(true);
            if (value.trim() && items.length > 0) setOpen(true);
          }}
          onBlur={() => {
            setFocused(false);
          }}
          onSubmitEditing={() => {
            setOpen(false);
            if (onSubmitQuery) onSubmitQuery(value.trim());
          }}
          style={[
            styles.input,
            Platform.OS === 'web' ? ({ outlineStyle: 'none', boxShadow: 'none' } as any) : null
          ]}
          {...(Platform.OS === 'web'
            ? ({
                role: 'combobox',
                'aria-expanded': open,
                'aria-autocomplete': 'list',
                autoComplete: 'off'
              } as any)
            : {})}
        />
        {value ? (
          <Pressable
            accessibilityLabel="Clear search"
            onPress={() => {
              onChangeText('');
              setItems([]);
              setOpen(false);
            }}
            style={styles.clearBtn}
          >
            <Text style={styles.clearTxt}>×</Text>
          </Pressable>
        ) : null}
      </View>

      {open && value.trim().length > 0 ? (
        <View
          style={[
            styles.dropdown,
            Platform.OS === 'web'
              ? ({ boxShadow: '0 12px 28px rgba(15, 23, 42, 0.18)' } as any)
              : null
          ]}
        >
          {loading ? (
            <Text style={styles.statusTxt}>Searching...</Text>
          ) : items.length === 0 ? (
            <Text style={styles.statusTxt}>No matches found for &quot;{value.trim()}&quot;</Text>
          ) : (
            <ScrollView style={{ maxHeight: 280 }} keyboardShouldPersistTaps="handled">
              {items.slice(0, 10).map((item, idx) => (
                <Pressable
                  key={item.id}
                  onPress={() => handleSelect(item)}
                  style={[styles.itemRow, idx === activeIdx && styles.itemActive]}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.itemTitle} numberOfLines={1}>{item.title}</Text>
                    {item.subtitle ? (
                      <Text style={styles.itemSub} numberOfLines={1}>{item.subtitle}</Text>
                    ) : null}
                  </View>
                  {item.badge ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeTxt}>{item.badge}</Text>
                    </View>
                  ) : null}
                </Pressable>
              ))}
            </ScrollView>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'relative', width: '100%', zIndex: 50, overflow: 'visible' as any },
  label: { fontSize: 13, fontWeight: '700', color: '#0F172A', marginBottom: 5 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 9,
    backgroundColor: '#FFFFFF',
    minHeight: 44,
    paddingHorizontal: 12
  },
  inputRowFocused: {
    borderColor: '#0D9488'
  },
  input: { flex: 1, minWidth: 0, height: 42, fontSize: 14, color: '#0F172A', borderWidth: 0, backgroundColor: 'transparent' },
  clearBtn: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: '#F1F5F9', marginLeft: 6 },
  clearTxt: { fontSize: 16, fontWeight: '800', color: '#475569', lineHeight: 18 },
  dropdown: {
    position: Platform.OS === 'web' ? ('absolute' as any) : 'relative',
    top: Platform.OS === 'web' ? '100%' : undefined,
    left: 0,
    right: 0,
    marginTop: 5,
    backgroundColor: '#FFFFFF',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowColor: '#0F172A',
    shadowOpacity: 0.16,
    shadowRadius: 16,
    elevation: 10,
    overflow: 'hidden',
    zIndex: 1200
  },
  statusTxt: { padding: 12, fontSize: 12.5, color: '#64748B', backgroundColor: '#FFFFFF' },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: '#F1F5F9',
    backgroundColor: '#FFFFFF'
  },
  itemActive: { backgroundColor: '#F0FDFA' },
  itemTitle: { fontSize: 13.5, fontWeight: '800', color: '#0F2747' },
  itemSub: { fontSize: 11.5, color: '#64748B', marginTop: 1 },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: '#E2E8F0',
    flexShrink: 0
  },
  badgeTxt: { fontSize: 10.5, fontWeight: '800', color: '#334155' }
});
