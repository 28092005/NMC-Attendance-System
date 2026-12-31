import React, { useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

export interface FieldPosition {
  xPct: number; // 0..100 (left-to-right center anchor)
  yPct: number; // 0..100 (top-to-bottom center anchor)
  scale?: number; // 0.6..1.6
}

export interface CanvaDraggableItem {
  key: string;
  label: string;
  icon: string;
  defaultPos: FieldPosition;
  render: () => React.ReactNode;
}

interface Props {
  width: number;
  height: number;
  items: CanvaDraggableItem[];
  positions: Record<string, FieldPosition>;
  onChangePositions: (next: Record<string, FieldPosition>) => void;
  onResetPositions: () => void;
  background?: React.ReactNode;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  leftStripeColor?: string | null;
  bgColor?: string;
  readOnly?: boolean;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

export function CanvaCardCanvas({
  width,
  height,
  items,
  positions,
  onChangePositions,
  onResetPositions,
  background,
  header,
  footer,
  leftStripeColor = null,
  bgColor = '#FFFFFF',
  readOnly = false
}: Props) {
  const [selectedKey, setSelectedKey] = useState<string | null>(items[0]?.key ?? null);
  const [snapX, setSnapX] = useState(false);
  const [snapY, setSnapY] = useState(false);
  const dragRef = useRef<{
    key: string;
    startX: number;
    startY: number;
    origXPct: number;
    origYPct: number;
  } | null>(null);

  const getPos = (item: CanvaDraggableItem): FieldPosition =>
    positions[item.key] ?? item.defaultPos;

  const updateOne = (key: string, patch: Partial<FieldPosition>, fallback: FieldPosition) => {
    const cur = positions[key] ?? fallback;
    onChangePositions({
      ...positions,
      [key]: {
        xPct: clamp(Math.round((patch.xPct ?? cur.xPct) * 10) / 10, 4, 96),
        yPct: clamp(Math.round((patch.yPct ?? cur.yPct) * 10) / 10, 6, 94),
        scale: clamp(Math.round((patch.scale ?? cur.scale ?? 1) * 100) / 100, 0.6, 1.6)
      }
    });
  };

  const selectedItem = items.find((i) => i.key === selectedKey) ?? items[0] ?? null;
  const selectedPos = selectedItem ? getPos(selectedItem) : null;

  // Web pointer handlers for buttery mouse + finger touch dragging
  const makePointerProps = (item: CanvaDraggableItem) => {
    if (Platform.OS !== 'web') return {};
    return {
      onPointerDown: (e: any) => {
        e.stopPropagation?.();
        const pos = getPos(item);
        setSelectedKey(item.key);
        dragRef.current = {
          key: item.key,
          startX: e.clientX ?? e.nativeEvent?.pageX ?? 0,
          startY: e.clientY ?? e.nativeEvent?.pageY ?? 0,
          origXPct: pos.xPct,
          origYPct: pos.yPct
        };
        try {
          e.currentTarget?.setPointerCapture?.(e.pointerId);
        } catch {}
      },
      onPointerMove: (e: any) => {
        const d = dragRef.current;
        if (!d || d.key !== item.key) return;
        e.preventDefault?.();
        e.stopPropagation?.();
        const cx = e.clientX ?? e.nativeEvent?.pageX ?? d.startX;
        const cy = e.clientY ?? e.nativeEvent?.pageY ?? d.startY;
        let nextX = d.origXPct + ((cx - d.startX) / Math.max(width, 1)) * 100;
        let nextY = d.origYPct + ((cy - d.startY) / Math.max(height, 1)) * 100;
        // Snap-to-center magnetism (2.5% tolerance)
        if (Math.abs(nextX - 50) <= 2.5) {
          nextX = 50;
          setSnapX(true);
        } else {
          setSnapX(false);
        }
        if (Math.abs(nextY - 50) <= 2.5) {
          nextY = 50;
          setSnapY(true);
        } else {
          setSnapY(false);
        }
        updateOne(item.key, { xPct: nextX, yPct: nextY }, item.defaultPos);
      },
      onPointerUp: (e: any) => {
        if (dragRef.current?.key === item.key) {
          dragRef.current = null;
          setSnapX(false);
          setSnapY(false);
          try {
            e.currentTarget?.releasePointerCapture?.(e.pointerId);
          } catch {}
        }
      },
      onPointerCancel: () => {
        dragRef.current = null;
        setSnapX(false);
        setSnapY(false);
      }
    };
  };

  return (
    <View style={{ width: '100%', alignItems: 'center', gap: 10 }}>
      {/* Live Interactive Canvas */}
      <View
        style={[
          styles.canvas,
          { width, height, backgroundColor: bgColor }
        ]}
      >
        {background}
        {/* Left accent stripe for Classic Banner layout */}
        {leftStripeColor ? (
          <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width: 12, backgroundColor: leftStripeColor, zIndex: 5 }} />
        ) : null}
        {/* Subtle Canva drag hint grid */}
        <View pointerEvents="none" style={styles.hintGrid} />
        {snapX ? <View pointerEvents="none" style={styles.snapLineV} /> : null}
        {snapY ? <View pointerEvents="none" style={styles.snapLineH} /> : null}

        {header ? (
          <View pointerEvents="none" style={[styles.headerLayer, leftStripeColor ? { left: 12 } : null]}>
            {header}
          </View>
        ) : null}

        {/* Free-movable elements (rendered identically in both Fixed Preview & Canva Drag modes!) */}
        {items.map((item) => {
          const pos = getPos(item);
          const selected = !readOnly && selectedKey === item.key;
          const sc = pos.scale ?? 1;
          return (
            <View
              key={item.key}
              {...(!readOnly ? (makePointerProps(item) as any) : {})}
              onTouchStart={!readOnly ? () => setSelectedKey(item.key) : undefined}
              style={[
                styles.dragItem,
                {
                  left: `${pos.xPct}%` as any,
                  top: `${pos.yPct}%` as any,
                  transform: [{ translateX: '-50%' as any }, { translateY: '-50%' as any }, { scale: sc }],
                  zIndex: selected ? 30 : 12
                },
                selected && styles.dragItemSelected,
                !readOnly && Platform.OS === 'web' ? ({ cursor: 'grab', touchAction: 'none', userSelect: 'none' } as any) : null
              ]}
            >
              {selected ? (
                <View pointerEvents="none" style={styles.tagPill}>
                  <Text style={styles.tagPillTxt}>{item.icon} {item.label}</Text>
                </View>
              ) : null}
              {item.render()}
            </View>
          );
        })}

        {footer ? (
          <View pointerEvents="none" style={[styles.footerLayer, leftStripeColor ? { left: 12 } : null]}>
            {footer}
          </View>
        ) : null}
      </View>

      {/* Phone + Desktop Friendly Canva Toolbar (hidden in locked Fixed Layout view) */}
      {!readOnly ? (
      <View style={styles.toolbar}>
        <Text style={styles.toolbarHint}>
          ✋ Drag any element directly with mouse/finger — or tap a chip below &amp; nudge:
        </Text>

        {/* Field Quick-Select Chips */}
        <View style={styles.chipRow}>
          {items.map((item) => {
            const on = selectedKey === item.key;
            return (
              <Pressable
                key={item.key}
                onPress={() => setSelectedKey(item.key)}
                style={[styles.selChip, on && styles.selChipOn]}
              >
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: on ? '#FFFFFF' : '#0F2747' }}>
                  {item.icon} {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Precision Nudge + Scale + Reset Controls */}
        {selectedItem && selectedPos ? (
          <View style={styles.controlBar}>
            <View style={styles.dpad}>
              <Pressable style={styles.nudgeBtn} onPress={() => updateOne(selectedItem.key, { xPct: selectedPos.xPct - 2 }, selectedItem.defaultPos)}>
                <Text style={styles.nudgeTxt}>⬅</Text>
              </Pressable>
              <Pressable style={styles.nudgeBtn} onPress={() => updateOne(selectedItem.key, { yPct: selectedPos.yPct - 2 }, selectedItem.defaultPos)}>
                <Text style={styles.nudgeTxt}>⬆</Text>
              </Pressable>
              <Pressable style={styles.nudgeBtn} onPress={() => updateOne(selectedItem.key, { yPct: selectedPos.yPct + 2 }, selectedItem.defaultPos)}>
                <Text style={styles.nudgeTxt}>⬇</Text>
              </Pressable>
              <Pressable style={styles.nudgeBtn} onPress={() => updateOne(selectedItem.key, { xPct: selectedPos.xPct + 2 }, selectedItem.defaultPos)}>
                <Text style={styles.nudgeTxt}>➡</Text>
              </Pressable>
            </View>

            <View style={styles.dpad}>
              <Pressable style={styles.nudgeBtn} onPress={() => updateOne(selectedItem.key, { scale: (selectedPos.scale ?? 1) - 0.1 }, selectedItem.defaultPos)}>
                <Text style={styles.nudgeTxt}>🔍−</Text>
              </Pressable>
              <Text style={styles.coordTxt}>{Math.round((selectedPos.scale ?? 1) * 100)}%</Text>
              <Pressable style={styles.nudgeBtn} onPress={() => updateOne(selectedItem.key, { scale: (selectedPos.scale ?? 1) + 0.1 }, selectedItem.defaultPos)}>
                <Text style={styles.nudgeTxt}>🔍+</Text>
              </Pressable>
            </View>

            <Pressable style={styles.actionPill} onPress={() => updateOne(selectedItem.key, { xPct: 50 }, selectedItem.defaultPos)}>
              <Text style={styles.actionTxt}>🎯 Center</Text>
            </Pressable>

            <Text style={styles.coordTxt}>
              X: {Math.round(selectedPos.xPct)}% · Y: {Math.round(selectedPos.yPct)}%
            </Text>
          </View>
        ) : null}
      </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  canvas: {
    position: 'relative',
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#0D9488',
    overflow: 'hidden'
  },
  hintGrid: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 1
  },
  snapLineV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: '50%' as any,
    width: 1,
    borderLeftWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: '#0D9488',
    zIndex: 25
  },
  snapLineH: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '50%' as any,
    height: 1,
    borderTopWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: '#0D9488',
    zIndex: 25
  },
  headerLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 4
  },
  footerLayer: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: 4
  },
  dragItem: {
    position: 'absolute',
    padding: 3,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: 'transparent'
  },
  dragItemSelected: {
    borderColor: '#0D9488',
    borderStyle: 'dashed',
    backgroundColor: 'rgba(13,148,136,0.08)'
  },
  tagPill: {
    position: 'absolute',
    top: -22,
    left: 0,
    backgroundColor: '#0F2747',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : null)
  },
  tagPillTxt: { color: '#FFFFFF', fontSize: 8.5, fontWeight: '800' },
  toolbar: {
    width: '100%',
    backgroundColor: '#F0FDFA',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#99F6E4',
    padding: 10,
    gap: 8
  },
  toolbarHint: { fontSize: 11.5, fontWeight: '700', color: '#0F766E' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  selChip: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  },
  selChipOn: { backgroundColor: '#0F2747', borderColor: '#0F2747' },
  controlBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  dpad: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  nudgeBtn: {
    minWidth: 34,
    minHeight: 34,
    paddingHorizontal: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center'
  },
  nudgeTxt: { fontSize: 13, fontWeight: '800' },
  actionPill: {
    minHeight: 34,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#0D9488',
    backgroundColor: '#FFFFFF',
    justifyContent: 'center'
  },
  actionTxt: { fontSize: 11.5, fontWeight: '800', color: '#0F766E' },
  coordTxt: { fontSize: 11, fontWeight: '800', color: '#475569' }
});
