import { useRouter } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

export type SuperFlowStepKey = 'enquiries' | 'onboard' | 'plans' | 'tenants';

const FLOW_STEPS: Array<{
  key: SuperFlowStepKey;
  num: string;
  title: string;
  hint: string;
  href: string;
}> = [
  {
    key: 'enquiries',
    num: '1',
    title: 'Leads & Trial Requests',
    hint: 'Review incoming campus leads and click "Approve & Onboard" to pre-fill org details.',
    href: '/super/enquiries'
  },
  {
    key: 'onboard',
    num: '2',
    title: 'Onboard Org -> Select Plan & Add-Ons',
    hint: 'Enter org details, campus units & modules, then select the Plan + Add-On Services at the end to generate a Bill + Pay Link.',
    href: '/super/onboard'
  },
  {
    key: 'plans',
    num: '3',
    title: 'Plans, Features & Fee Gateways',
    hint: 'Click "Edit Plan" on any package to customize its price & features, set add-on rates, and configure 0% UPI vs card convenience fees.',
    href: '/super/plans'
  },
  {
    key: 'tenants',
    num: '4',
    title: 'Organizations, Holds & Pay Links',
    hint: 'Hold or Resume campuses (single or bulk), share client Payment Links (/pay?token=...), and record paid status.',
    href: '/super/tenants'
  }
];

export function SuperFlowGuide({ current }: { current: SuperFlowStepKey }) {
  const router = useRouter();
  const activeStep = FLOW_STEPS.find((s) => s.key === current) ?? FLOW_STEPS[0];

  return (
    <View style={styles.wrap}>
      <Text style={styles.kicker}>RECOMMENDED SAAS WORKFLOW &amp; SETUP GUIDE</Text>
      <View style={styles.stepsRow}>
        {FLOW_STEPS.map((st, idx) => {
          const isCur = st.key === current;
          return (
            <Pressable
              key={st.key}
              onPress={() => router.push(st.href as any)}
              style={[styles.stepPill, isCur && styles.stepPillActive]}
            >
              <View style={[styles.numCircle, isCur && { backgroundColor: '#FFFFFF' }]}>
                <Text style={{ fontSize: 11, fontWeight: '900', color: isCur ? '#0F2747' : '#FFFFFF' }}>
                  {st.num}
                </Text>
              </View>
              <Text style={[styles.stepTitle, isCur && { color: '#FFFFFF' }]} numberOfLines={1}>
                {st.title}
              </Text>
              {idx < FLOW_STEPS.length - 1 ? (
                <Text style={{ color: isCur ? '#99F6E4' : '#94A3B8', fontWeight: '900', marginLeft: 4 }}>→</Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.hintText}>
        💡 <Text style={{ fontWeight: '800', color: '#0F2747' }}>Where you are:</Text> {activeStep.hint}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#F0FDFA',
    borderWidth: 1,
    borderColor: '#99F6E4',
    gap: 8,
    marginBottom: 14
  },
  kicker: { fontSize: 10.5, fontWeight: '900', color: '#0F766E', letterSpacing: 1 },
  stepsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  stepPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  },
  stepPillActive: {
    backgroundColor: '#0F2747',
    borderColor: '#0F2747'
  },
  numCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#0D9488',
    alignItems: 'center',
    justifyContent: 'center'
  },
  stepTitle: { fontSize: 11.5, fontWeight: '800', color: '#0F2747' },
  hintText: { fontSize: 12, color: '#334155', lineHeight: 17 }
});
