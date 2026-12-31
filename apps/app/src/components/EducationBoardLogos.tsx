import React, { useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

export interface EducationBoardItem {
  code: string;
  shortName: string;
  fullName: string;
  sub: string;
  color: string;
  accentBg: string;
  svg: string;
}

const KSEAB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><defs><linearGradient id="kaGold" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#F59E0B"/><stop offset="50%" stop-color="#D97706"/><stop offset="100%" stop-color="#92400E"/></linearGradient><linearGradient id="kaRed" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#B91C1C"/><stop offset="100%" stop-color="#7F1D1D"/></linearGradient><path id="kaTopArc" d="M 32,100 A 68,68 0 1,1 168,100"/><path id="kaBotArc" d="M 168,102 A 68,68 0 1,1 32,102"/></defs><circle cx="100" cy="100" r="95" fill="#FFFBEB" stroke="url(#kaGold)" stroke-width="5"/><circle cx="100" cy="100" r="88" fill="none" stroke="#B91C1C" stroke-width="2" stroke-dasharray="4 3"/><circle cx="100" cy="100" r="82" fill="none" stroke="url(#kaRed)" stroke-width="24"/><circle cx="100" cy="100" r="62" fill="#FFFFFF" stroke="url(#kaGold)" stroke-width="3.5"/><text font-family="Georgia,serif" font-size="11.5" font-weight="700" fill="#FEF3C7" letter-spacing="1.6"><textPath href="#kaTopArc" startOffset="50%" text-anchor="middle">KARNATAKA STATE BOARD</textPath></text><text font-family="Arial,sans-serif" font-size="10.5" font-weight="800" fill="#FDE68A" letter-spacing="2.2"><textPath href="#kaBotArc" startOffset="50%" text-anchor="middle">KSEAB · SSLC · PU</textPath></text><g stroke="#F59E0B" stroke-width="2" stroke-linecap="round"><line x1="100" y1="47" x2="100" y2="57"/><line x1="77" y1="53" x2="82" y2="61"/><line x1="123" y1="53" x2="118" y2="61"/><line x1="60" y1="68" x2="68" y2="73"/><line x1="140" y1="68" x2="132" y2="73"/></g><path d="M100 60 C106 68 107 75 100 79 C93 75 94 68 100 60 Z" fill="#F59E0B"/><path d="M100 65 C103 70 103 74 100 77 C97 74 97 70 100 65 Z" fill="#FEF08A"/><path d="M72 95 C72 82 128 82 128 95 Z" fill="url(#kaRed)" opacity="0.92"/><rect x="66" y="95" width="68" height="4" rx="2" fill="url(#kaGold)"/><path d="M65 110 C80 104 92 106 100 112 C108 106 120 104 135 110 L135 130 C120 124 108 126 100 132 C92 126 80 124 65 130 Z" fill="#FEF3C7" stroke="#92400E" stroke-width="2.5" stroke-linejoin="round"/><line x1="100" y1="112" x2="100" y2="132" stroke="#92400E" stroke-width="2"/><path d="M71 115 Q84 112 94 117 M71 121 Q84 118 94 123" fill="none" stroke="#B45309" stroke-width="1.5"/><path d="M129 115 Q116 112 106 117 M129 121 Q116 118 106 123" fill="none" stroke="#B45309" stroke-width="1.5"/><rect x="74" y="137" width="52" height="14" rx="7" fill="url(#kaRed)"/><text x="100" y="147.5" font-family="Arial,sans-serif" font-size="8.5" font-weight="800" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.8">SATS READY</text></svg>`;

const MSBSHSE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><defs><linearGradient id="mhTeal" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#0F766E"/><stop offset="100%" stop-color="#115E59"/></linearGradient><linearGradient id="mhGold" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#FBBF24"/><stop offset="100%" stop-color="#D97706"/></linearGradient><path id="mhTopArc" d="M 32,100 A 68,68 0 1,1 168,100"/><path id="mhBotArc" d="M 168,102 A 68,68 0 1,1 32,102"/></defs><circle cx="100" cy="100" r="95" fill="#F0FDFA" stroke="url(#mhGold)" stroke-width="5"/><circle cx="100" cy="100" r="88" fill="none" stroke="#0F766E" stroke-width="2" stroke-dasharray="3 3"/><circle cx="100" cy="100" r="82" fill="none" stroke="url(#mhTeal)" stroke-width="24"/><circle cx="100" cy="100" r="62" fill="#FFFFFF" stroke="url(#mhGold)" stroke-width="3.5"/><text font-family="Georgia,serif" font-size="11" font-weight="700" fill="#ECFDF5" letter-spacing="1.2"><textPath href="#mhTopArc" startOffset="50%" text-anchor="middle">MAHARASHTRA STATE BOARD</textPath></text><text font-family="Arial,sans-serif" font-size="10.5" font-weight="800" fill="#FDE68A" letter-spacing="1.9"><textPath href="#mhBotArc" startOffset="50%" text-anchor="middle">MSBSHSE · SSC · HSC</textPath></text><path d="M100 50 L132 62 L132 95 C132 117 118 131 100 139 C82 131 68 117 68 95 L68 62 Z" fill="#F0FDFA" stroke="url(#mhTeal)" stroke-width="3.5" stroke-linejoin="round"/><path d="M100 57 L125 66 L125 94 C125 112 114 124 100 131 C86 124 75 112 75 94 L75 66 Z" fill="none" stroke="url(#mhGold)" stroke-width="1.8"/><circle cx="100" cy="83" r="10" fill="url(#mhGold)"/><g stroke="#D97706" stroke-width="2" stroke-linecap="round"><line x1="100" y1="65" x2="100" y2="69"/><line x1="87" y1="70" x2="90" y2="73"/><line x1="113" y1="70" x2="110" y2="73"/><line x1="82" y1="83" x2="86" y2="83"/><line x1="118" y1="83" x2="114" y2="83"/></g><path d="M77 96 C87 91 95 93 100 98 C105 93 113 91 123 96 L123 112 C113 107 105 109 100 114 C95 109 87 107 77 112 Z" fill="#FFFFFF" stroke="#0F766E" stroke-width="2.2" stroke-linejoin="round"/><line x1="100" y1="98" x2="100" y2="114" stroke="#0F766E" stroke-width="1.8"/><path d="M55 113 C49 103 50 90 58 81 M56 120 C59 128 65 134 73 137" fill="none" stroke="#16A34A" stroke-width="2.8" stroke-linecap="round"/><path d="M145 113 C151 103 150 90 142 81 M144 120 C141 128 135 134 127 137" fill="none" stroke="#16A34A" stroke-width="2.8" stroke-linecap="round"/><rect x="74" y="139" width="52" height="14" rx="7" fill="url(#mhTeal)"/><text x="100" y="149.5" font-family="Arial,sans-serif" font-size="8.2" font-weight="800" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.8">EST. 1966</text></svg>`;

const GBSHSE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200"><defs><linearGradient id="gaBlue" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#3730A3"/><stop offset="100%" stop-color="#1E1B4B"/></linearGradient><linearGradient id="gaGold" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#FCD34D"/><stop offset="100%" stop-color="#D97706"/></linearGradient><path id="gaTopArc" d="M 32,100 A 68,68 0 1,1 168,100"/><path id="gaBotArc" d="M 168,102 A 68,68 0 1,1 32,102"/></defs><circle cx="100" cy="100" r="95" fill="#EEF2FF" stroke="url(#gaGold)" stroke-width="5"/><circle cx="100" cy="100" r="88" fill="none" stroke="#3730A3" stroke-width="2" stroke-dasharray="4 3"/><circle cx="100" cy="100" r="82" fill="none" stroke="url(#gaBlue)" stroke-width="24"/><circle cx="100" cy="100" r="62" fill="#FFFFFF" stroke="url(#gaGold)" stroke-width="3.5"/><text font-family="Georgia,serif" font-size="11.5" font-weight="700" fill="#E0E7FF" letter-spacing="1.6"><textPath href="#gaTopArc" startOffset="50%" text-anchor="middle">GOA STATE BOARD</textPath></text><text font-family="Arial,sans-serif" font-size="10.5" font-weight="800" fill="#FDE68A" letter-spacing="1.9"><textPath href="#gaBotArc" startOffset="50%" text-anchor="middle">GBSHSE · SSC · HSSC</textPath></text><circle cx="100" cy="70" r="11" fill="#FDE68A" stroke="#D97706" stroke-width="1.5"/><path d="M100 54 C105 62 105 69 100 73 C95 69 95 62 100 54 Z" fill="#F59E0B"/><polygon points="94,76 106,76 103,104 97,104" fill="url(#gaBlue)"/><rect x="90" y="74" width="20" height="4" rx="2" fill="url(#gaGold)"/><path d="M66 101 C80 95 92 97 100 103 C108 97 120 95 134 101 L134 119 C120 113 108 115 100 121 C92 115 80 113 66 119 Z" fill="#EEF2FF" stroke="#3730A3" stroke-width="2.4" stroke-linejoin="round"/><line x1="100" y1="103" x2="100" y2="121" stroke="#3730A3" stroke-width="2"/><path d="M64 127 Q76 121 88 127 T112 127 T136 127" fill="none" stroke="#0284C7" stroke-width="2.8" stroke-linecap="round"/><path d="M72 134 Q86 129 100 134 T128 134" fill="none" stroke="#38BDF8" stroke-width="2.2" stroke-linecap="round"/><rect x="74" y="139" width="52" height="14" rx="7" fill="url(#gaBlue)"/><text x="100" y="149.5" font-family="Arial,sans-serif" font-size="8.2" font-weight="800" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.8">EST. 1975</text></svg>`;

export const SUPPORTED_BOARDS: EducationBoardItem[] = [
  {
    code: 'KSEAB',
    shortName: 'Karnataka Board',
    fullName: 'Karnataka State Education Board (KSEAB / PU Board)',
    sub: 'SSLC & Pre-University Colleges · SATS API Ready',
    color: '#B45309',
    accentBg: '#FFFBEB',
    svg: KSEAB_SVG
  },
  {
    code: 'MSBSHSE',
    shortName: 'Maharashtra Board',
    fullName: 'Maharashtra State Board of Secondary & Higher Secondary Education (MSBSHSE)',
    sub: 'SSC Schools & HSC Junior Colleges',
    color: '#0F766E',
    accentBg: '#F0FDFA',
    svg: MSBSHSE_SVG
  },
  {
    code: 'GBSHSE',
    shortName: 'Goa Board',
    fullName: 'Goa Board of Secondary & Higher Secondary Education (GBSHSE)',
    sub: 'Secondary & Higher Secondary Institutions',
    color: '#3730A3',
    accentBg: '#EEF2FF',
    svg: GBSHSE_SVG
  }
];

function BoardEmblem({ board, hovered }: { board: EducationBoardItem; hovered: boolean }) {
  const dataUri = `data:image/svg+xml;utf8,${encodeURIComponent(board.svg)}`;
  if (Platform.OS === 'web') {
    return React.createElement('img', {
      src: dataUri,
      alt: board.fullName,
      title: board.fullName,
      style: {
        width: 78,
        height: 78,
        objectFit: 'contain',
        display: 'block',
        flexShrink: 0,
        transition: 'filter 0.25s ease, transform 0.25s ease',
        filter: hovered ? 'grayscale(0%) saturate(1.08) drop-shadow(0 6px 14px rgba(15,39,71,0.16))' : 'grayscale(18%) drop-shadow(0 3px 8px rgba(15,39,71,0.08))',
        transform: hovered ? 'scale(1.06)' : 'scale(1)'
      }
    });
  }
  return (
    <View style={[styles.nativeFallback, { borderColor: board.color, backgroundColor: board.accentBg }]}>
      <Text style={{ fontWeight: '900', fontSize: 13, color: board.color }}>{board.code}</Text>
    </View>
  );
}

export function EducationBoardLogosRow() {
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);

  return (
    <View style={styles.row}>
      {SUPPORTED_BOARDS.map((b) => {
        const hovered = hoveredCode === b.code;
        return (
          <View
            key={b.code}
            accessibilityLabel={b.fullName}
            {...(Platform.OS === 'web'
              ? ({
                  title: b.fullName,
                  onMouseEnter: () => setHoveredCode(b.code),
                  onMouseLeave: () => setHoveredCode(null)
                } as any)
              : {})}
            style={[
              styles.card,
              {
                borderColor: hovered ? `${b.color}88` : '#E2E8F0',
                backgroundColor: hovered ? b.accentBg : '#F8FAFC'
              }
            ]}
          >
            <View style={styles.logoFrame}>
              <BoardEmblem board={b} hovered={hovered} />
            </View>
            <View style={styles.meta}>
              <Text style={styles.name}>{b.shortName}</Text>
              <Text style={[styles.codeTag, { color: b.color }]}>{b.code}</Text>
              <Text style={styles.sub}>{b.sub}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 16,
    width: '100%',
    maxWidth: 1120,
    marginTop: 18
  },
  card: {
    flex: 1,
    minWidth: 265,
    maxWidth: 360,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 18,
    borderRadius: 16,
    borderWidth: 1.5,
    minHeight: 112
  },
  logoFrame: {
    width: 82,
    height: 82,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  meta: {
    flex: 1,
    minWidth: 0
  },
  name: {
    fontSize: 16,
    fontWeight: '900',
    color: '#0F2747'
  },
  codeTag: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginTop: 2
  },
  sub: {
    fontSize: 12,
    color: '#475569',
    marginTop: 3,
    lineHeight: 17
  },
  nativeFallback: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
