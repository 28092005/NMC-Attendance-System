import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  ADDON_PACK_OPTIONS,
  BILLING_CYCLE_OPTIONS,
  DEFAULT_ADDON_PACKS,
  ORG_MODULE_PAGES,
  PRODUCT_SKU_OPTIONS,
  resolveLockedModules,
  SUBSCRIPTION_REMINDER_OPTIONS,
  SUBSCRIPTION_STATUS_OPTIONS,
  type AddonPackKey,
  type ProductSku
} from '@campus/shared';
import { CalendarDatePickerField } from '@/components/CalendarDatePicker';
import { formatNumber, plural } from '@/utils/format';
import { Card, FormField } from '@/components/ui';

export interface SubscriptionSkuModulesValue {
  plan_id: string;
  status: 'PENDING' | 'TRIAL' | 'ACTIVE' | 'GRACE' | 'EXPIRED' | 'CANCELLED';
  billing_cycle: 'MONTHLY' | 'QUARTERLY' | 'YEARLY' | 'CUSTOM';
  coupon_code: string;
  start_date: string;
  end_date: string;
  reminder_days: number[];
  reminder_daily_from_13: boolean;
  product_sku: ProductSku;
  addon_packs: Record<AddonPackKey, boolean>;
  web_app: boolean;
  phone_app: boolean;
  pages: string[];
}

export function addDaysToDate(dateStr: string, days: number): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? new Date(`${dateStr}T00:00:00Z`) : new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function makeDefaultSubscriptionSkuValue(defaultPlanId = ''): SubscriptionSkuModulesValue {
  const today = new Date().toISOString().slice(0, 10);
  const locked = resolveLockedModules('FULL_CAMPUS');
  return {
    plan_id: defaultPlanId,
    status: 'TRIAL',
    billing_cycle: 'MONTHLY',
    coupon_code: '',
    start_date: today,
    end_date: addDaysToDate(today, 30),
    reminder_days: [60, 45, 30, 21, 14],
    reminder_daily_from_13: true,
    product_sku: 'FULL_CAMPUS',
    addon_packs: { ...DEFAULT_ADDON_PACKS },
    web_app: true,
    phone_app: true,
    pages: [...locked]
  };
}

export interface BillingAddonItem {
  id?: string;
  code: string;
  name: string;
  description?: string;
  price_paise: number;
  billing_unit?: string;
  billing_cycle?: string;
  allow_on_trial?: boolean;
  recommended_plan_codes?: string[];
  max_students_recommended?: number | null;
  max_devices_recommended?: number | null;
  max_units_recommended?: number | null;
}

function SelectBox({
  label,
  value,
  options,
  onChange
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (v: string) => void;
}) {
  return (
    <View style={{ flex: 1, minWidth: 190, marginBottom: 12 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {Platform.OS === 'web' ? (
        // @ts-ignore web-only native select matching reference images
        <select
          value={value}
          onChange={(e: any) => onChange(e.target.value)}
          style={{
            marginTop: 5,
            width: '100%',
            height: 44,
            paddingLeft: 12,
            paddingRight: 12,
            borderRadius: 8,
            border: '1px solid #CBD5E1',
            backgroundColor: '#FFFFFF',
            color: '#0F172A',
            fontSize: 14,
            fontWeight: 600
          }}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
          {options.map((o) => {
            const active = o.value === value;
            return (
              <Pressable
                key={o.value}
                onPress={() => onChange(o.value)}
                style={[styles.fallbackChip, active && { backgroundColor: '#0F2747', borderColor: '#0F2747' }]}
              >
                <Text style={{ fontSize: 12, fontWeight: '700', color: active ? '#FFFFFF' : '#334155' }}>
                  {o.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

function DateInputBox({
  label,
  value,
  onChange
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <CalendarDatePickerField
      label={label}
      value={value}
      onChange={onChange}
    />
  );
}

function CheckboxItem({
  checked,
  locked = false,
  label,
  description,
  onPress
}: {
  checked: boolean;
  locked?: boolean;
  label: string;
  description?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      disabled={locked}
      onPress={onPress}
      style={[
        styles.checkRow,
        locked && { opacity: 0.72 }
      ]}
    >
      <View
        style={[
          styles.checkbox,
          checked && { backgroundColor: locked ? '#64748B' : '#0D9488', borderColor: locked ? '#64748B' : '#0D9488' }
        ]}
      >
        {checked ? <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 11 }}>✓</Text> : null}
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 13, fontWeight: checked ? '700' : '500', color: '#0F172A' }}>
          {label}
          {locked ? <Text style={{ fontSize: 11, color: '#64748B' }}> (locked by SKU)</Text> : null}
        </Text>
        {description ? <Text style={{ fontSize: 11, color: '#64748B', marginTop: 1 }}>{description}</Text> : null}
      </View>
    </Pressable>
  );
}

/**
 * Shared Subscription + Package/Plan + Product SKU + Add-on Packs + Modules & Pages section
 * matching BOTH reference images — rendered on:
 * - /super/onboard (new organization onboarding page)
 * - /super/tenants/:slug (Super Admin organization configuration page)
 */
export function SubscriptionSkuModulesSection({
  plans,
  billingAddons = [],
  selectedAddonCodes = [],
  onToggleAddonCode,
  value,
  onChange,
  footer
}: {
  plans: any[];
  billingAddons?: BillingAddonItem[];
  selectedAddonCodes?: string[];
  onToggleAddonCode?: (code: string) => void;
  value: SubscriptionSkuModulesValue;
  onChange: (next: SubscriptionSkuModulesValue) => void;
  footer?: React.ReactNode;
}) {
  const lockedModules = new Set(resolveLockedModules(value.product_sku));
  const selectedSku = PRODUCT_SKU_OPTIONS.find((s) => s.key === value.product_sku) ?? PRODUCT_SKU_OPTIONS[2];
  const selectedPlan = plans.find((p) => p.id === value.plan_id);
  const basePaise = Number(selectedPlan?.price_paise ?? 0);
  const enabledBillingAddons = billingAddons.filter((a) => selectedAddonCodes.includes(a.code));
  const addonsPaise = enabledBillingAddons.reduce((sum, a) => sum + Number(a.price_paise ?? 0), 0);
  const totalPaise = basePaise + addonsPaise;

  const syncCycleAndEndFromPlan = (planObj: any, startDate: string): { cycle: SubscriptionSkuModulesValue['billing_cycle']; endDate: string } => {
    const rawCycle = String(planObj?.billing_cycle ?? 'MONTHLY').toUpperCase();
    const cycle: SubscriptionSkuModulesValue['billing_cycle'] =
      rawCycle === 'YEARLY' || rawCycle === 'QUARTERLY' || rawCycle === 'CUSTOM' ? rawCycle : 'MONTHLY';
    const validDays = Number(planObj?.validity_days ?? 0);
    const fallbackDays = BILLING_CYCLE_OPTIONS.find((b) => b.value === cycle)?.defaultDays ?? 30;
    return { cycle, endDate: addDaysToDate(startDate, validDays > 0 ? validDays : fallbackDays) };
  };

  const toggleReminderDay = (days: number) => {
    const exists = value.reminder_days.includes(days);
    onChange({
      ...value,
      reminder_days: exists
        ? value.reminder_days.filter((d) => d !== days)
        : [...value.reminder_days, days].sort((a, b) => b - a)
    });
  };

  const selectSku = (sku: ProductSku) => {
    const nextLocked = resolveLockedModules(sku);
    const merged = new Set<string>([...value.pages, ...nextLocked]);
    onChange({
      ...value,
      product_sku: sku,
      pages: ORG_MODULE_PAGES.map((m) => m.key).filter((k) => merged.has(k))
    });
  };

  const togglePage = (key: string) => {
    if (lockedModules.has(key)) return;
    const exists = value.pages.includes(key);
    onChange({
      ...value,
      pages: exists ? value.pages.filter((k) => k !== key) : [...value.pages, key]
    });
  };

  const previewChips = ORG_MODULE_PAGES.filter(
    (m) => lockedModules.has(m.key) || value.pages.includes(m.key)
  );

  return (
    <>
      {/* 3. Subscription (per Reference Image 1) */}
      <Card>
        <Text style={styles.secTitle}>3. Subscription</Text>
        <Text style={styles.secSub}>
          Trial vs live, billing cycle, and the renewal/AMC window. Start defaults to today. End date is required.
        </Text>

        <View style={styles.row3}>
          <SelectBox
            label="Activation / Billing Status"
            value={value.status}
            options={SUBSCRIPTION_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(v) => onChange({ ...value, status: v as SubscriptionSkuModulesValue['status'] })}
          />
          <SelectBox
            label="Billing cycle"
            value={value.billing_cycle}
            options={BILLING_CYCLE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(v) => {
              const nextCycle = v as SubscriptionSkuModulesValue['billing_cycle'];
              const defDays = BILLING_CYCLE_OPTIONS.find((b) => b.value === nextCycle)?.defaultDays ?? 365;
              onChange({
                ...value,
                billing_cycle: nextCycle,
                end_date: addDaysToDate(value.start_date, defDays)
              });
            }}
          />
        </View>
        <Text style={{ fontSize: 11.5, color: '#0F766E', fontWeight: '600', marginBottom: 10 }}>
          {totalPaise === 0
            ? 'Free Trial selected: Workspace starts in Trial with an automatic one-time First-Login Access Code (asked only once).'
            : value.status === 'ACTIVE'
              ? 'Active (Already Paid): Workspace unlocks immediately upon creation.'
              : 'Payment Pending: Workspace stays locked until the organization completes checkout using the generated Payment Link (or you mark Paid).'}
        </Text>

        <View style={styles.row2}>
          <DateInputBox
            label="Start"
            value={value.start_date}
            onChange={(v) => onChange({ ...value, start_date: v })}
          />
          <DateInputBox
            label="End date"
            value={value.end_date}
            onChange={(v) => onChange({ ...value, end_date: v })}
          />
        </View>

        <Text style={[styles.fieldLabel, { marginTop: 6, marginBottom: 6 }]}>Reminders for this organization</Text>
        <View style={{ gap: 6 }}>
          {SUBSCRIPTION_REMINDER_OPTIONS.map((opt) => (
            <CheckboxItem
              key={opt.days}
              checked={value.reminder_days.includes(opt.days)}
              label={opt.label}
              onPress={() => toggleReminderDay(opt.days)}
            />
          ))}
          <CheckboxItem
            checked={value.reminder_daily_from_13}
            label="Daily until the end date · every day from 13 days before, through the end date"
            onPress={() => onChange({ ...value, reminder_daily_from_13: !value.reminder_daily_from_13 })}
          />
        </View>
      </Card>

      {/* Package / Plan (per Reference Image 1 bottom) */}
      <Card>
        <Text style={styles.secTitle}>Package / Plan</Text>
        <Text style={styles.secSub}>
          Choosing a plan turns its modules on and keeps ticks that were not part of the previous plan. Add-on packs (SMS, WhatsApp, Email / SMTP) stay as ticked below.
        </Text>
        <SelectBox
          label="Plan purchased"
          value={value.plan_id}
          options={plans.map((p) => {
            const cyc = String(p.billing_cycle ?? 'MONTHLY').toLowerCase();
            const unitLbl = Number(p.validity_days) === 30 ? 'month' : Number(p.validity_days) >= 360 ? 'year' : `${p.validity_days}d`;
            return {
              value: p.id,
              label: `${p.name} (${p.code}) — ₹${(Number(p.price_paise) / 100).toLocaleString('en-IN')} / ${unitLbl}${cyc === 'custom' ? ' (custom)' : ''}`
            };
          })}
          onChange={(v) => {
            const nextPlan = plans.find((p) => p.id === v);
            if (!nextPlan) {
              onChange({ ...value, plan_id: v });
              return;
            }
            const { cycle, endDate } = syncCycleAndEndFromPlan(nextPlan, value.start_date);
            const isTrialPlan = nextPlan.code === 'FREE_TRIAL' || Number(nextPlan.price_paise ?? 0) === 0;
            onChange({
              ...value,
              plan_id: v,
              status: isTrialPlan ? 'TRIAL' : value.status,
              billing_cycle: cycle,
              end_date: endDate
            });
          }}
        />
        {selectedPlan ? (
          <View style={styles.corePill}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F2747' }}>
              Limits: {plural(selectedPlan.max_students, 'student')} · {formatNumber(selectedPlan.max_staff)} staff · {plural(selectedPlan.max_devices, 'scanner device')} · {plural(selectedPlan.max_institutions, 'unit')} · Valid {plural(selectedPlan.validity_days, 'day')} ({String(selectedPlan.billing_cycle ?? 'MONTHLY').toLowerCase()})
            </Text>
          </View>
        ) : null}

        {/* Dynamic Priced Add-On Services from DB */}
        {billingAddons.length > 0 && onToggleAddonCode ? (
          <View style={{ marginTop: 14 }}>
            <Text style={[styles.fieldLabel, { marginBottom: 6 }]}>Paid Add-On Services (Live DB Pricing)</Text>
            <View style={styles.addonGrid}>
              {billingAddons.map((addon) => {
                const checked = selectedAddonCodes.includes(addon.code);
                const priceInr = Number(addon.price_paise ?? 0) / 100;
                const isTrialPlan = selectedPlan?.code === 'FREE_TRIAL' || Number(selectedPlan?.price_paise ?? 0) === 0;
                const trialNote = isTrialPlan && !addon.allow_on_trial ? ' · Requires Paid override' : '';
                return (
                  <Pressable
                    key={addon.code}
                    onPress={() => onToggleAddonCode(addon.code)}
                    style={[
                      styles.addonCard,
                      checked && { borderColor: '#0D9488', borderWidth: 1.5, backgroundColor: '#F0FDFA' }
                    ]}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={[styles.checkbox, checked && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}>
                        {checked ? <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 11 }}>✓</Text> : null}
                      </View>
                      <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F172A', flex: 1 }}>{addon.name}</Text>
                      <Text style={{ fontSize: 12.5, fontWeight: '900', color: checked ? '#0D9488' : '#0F2747' }}>
                        +₹{formatNumber(priceInr)}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 11, color: '#64748B', marginTop: 4 }}>
                      {String(addon.billing_unit ?? 'PER_ORG').replace(/_/g, ' ').toLowerCase()}
                      {trialNote}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* Live Itemized Total Summary */}
        {selectedPlan ? (
          <View style={[styles.corePill, { marginTop: 14, backgroundColor: '#F0FDFA', borderColor: '#0D9488', borderWidth: 1.5 }]}>
            <Text style={{ fontSize: 12, fontWeight: '900', color: '#0F2747', marginBottom: 6 }}>
              LIVE AMOUNT SUMMARY TO COLLECT
            </Text>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 3 }}>
              <Text style={{ fontSize: 12.5, color: '#334155' }}>
                Base Plan: {selectedPlan.name} ({String(value.billing_cycle).toLowerCase()})
              </Text>
              <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#0F2747' }}>
                ₹{formatNumber(basePaise / 100)}
              </Text>
            </View>
            {enabledBillingAddons.map((a) => (
              <View key={`sum-${a.code}`} style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 2 }}>
                <Text style={{ fontSize: 12, color: '#0F766E' }}>+ Add-On: {a.name}</Text>
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#0F766E' }}>
                  +₹{formatNumber(Number(a.price_paise ?? 0) / 100)}
                </Text>
              </View>
            ))}
            <View style={{ height: 1, backgroundColor: '#99F6E4', marginVertical: 6 }} />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ fontSize: 14, fontWeight: '900', color: '#0F2747' }}>
                Total Amount to Collect
              </Text>
              <Text style={{ fontSize: 18, fontWeight: '900', color: '#0D9488' }}>
                ₹{formatNumber(totalPaise / 100)}
              </Text>
            </View>
          </View>
        ) : null}
      </Card>

      {/* 4. Product SKU & Add-on Packs (per Reference Image 2) */}
      <Card>
        <Text style={styles.secTitle}>4. Product SKU</Text>
        <Text style={styles.secSub}>
          Switching product keeps modules already ticked, and locks the modules required by the selected suite.
        </Text>

        <View style={{ gap: 10, marginTop: 6 }}>
          {PRODUCT_SKU_OPTIONS.map((sku) => {
            const active = value.product_sku === sku.key;
            return (
              <Pressable
                key={sku.key}
                onPress={() => selectSku(sku.key)}
                style={[
                  styles.radioCard,
                  active && { borderColor: '#0F2747', borderWidth: 2, backgroundColor: '#F1F5F9' }
                ]}
              >
                <View style={[styles.radioDotOuter, active && { borderColor: '#0D9488' }]}>
                  {active ? <View style={styles.radioDotInner} /> : null}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: '#0F172A' }}>{sku.label}</Text>
                  <Text style={{ fontSize: 12, color: '#64748B', marginTop: 2 }}>{sku.description}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.fieldLabel, { marginTop: 16, marginBottom: 8 }]}>Add-on packs</Text>
        <View style={styles.addonGrid}>
          {ADDON_PACK_OPTIONS.map((addon) => {
            const checked = Boolean(value.addon_packs[addon.key]);
            return (
              <Pressable
                key={addon.key}
                onPress={() =>
                  onChange({
                    ...value,
                    addon_packs: { ...value.addon_packs, [addon.key]: !checked }
                  })
                }
                style={[
                  styles.addonCard,
                  checked && { borderColor: '#0D9488', borderWidth: 1.5, backgroundColor: '#F0FDFA' }
                ]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={[styles.checkbox, checked && { backgroundColor: '#0D9488', borderColor: '#0D9488' }]}>
                    {checked ? <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 11 }}>✓</Text> : null}
                  </View>
                  <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F172A', flex: 1 }}>{addon.label}</Text>
                </View>
                <Text style={{ fontSize: 11, color: '#64748B', marginTop: 5 }}>{addon.description}</Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.fieldLabel, { marginTop: 16, marginBottom: 6 }]}>Core profile</Text>
        <View style={styles.corePill}>
          <Text style={{ fontSize: 13, fontWeight: '800', color: '#0F2747' }}>{selectedSku.coreProfile}</Text>
          <Text style={{ fontSize: 11, color: '#64748B', marginTop: 2 }}>
            Automatically configured by the selected Product SKU.
          </Text>
        </View>
      </Card>

      {/* 5. Modules & Pages + Live Left Menu Preview (per Reference Image 2 bottom) */}
      <Card>
        <Text style={styles.secTitle}>5. Modules & pages</Text>
        <Text style={styles.secSub}>
          Turn a module on to show it in the organization left menu. Grey locked ticks are required by the product SKU and cannot be removed.
        </Text>

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, marginBottom: 14 }}>
          <CheckboxItem
            checked={value.web_app}
            label="Web App Portal"
            onPress={() => onChange({ ...value, web_app: !value.web_app })}
          />
          <CheckboxItem
            checked={value.phone_app}
            label="Mobile App (iOS / Android)"
            onPress={() => onChange({ ...value, phone_app: !value.phone_app })}
          />
        </View>

        <View style={styles.previewBox}>
          <Text style={{ fontSize: 12, fontWeight: '800', color: '#0F2747', marginBottom: 4 }}>
            Organization left menu preview
          </Text>
          <Text style={{ fontSize: 11, color: '#64748B', marginBottom: 8 }}>
            What organization admins & staff will see. Unticked modules stay hidden on their sidebar.
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {previewChips.map((chip) => (
              <View key={chip.key} style={styles.previewChip}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: '#0F2747' }}>{chip.label}</Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.moduleGrid}>
          {ORG_MODULE_PAGES.map((mod) => {
            const isLocked = lockedModules.has(mod.key);
            const checked = isLocked || value.pages.includes(mod.key);
            return (
              <View key={mod.key} style={styles.moduleCell}>
                <CheckboxItem
                  checked={checked}
                  locked={isLocked}
                  label={mod.label}
                  onPress={() => togglePage(mod.key)}
                />
              </View>
            );
          })}
        </View>

        {footer ? <View style={{ marginTop: 16 }}>{footer}</View> : null}
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  secTitle: { fontSize: 17, fontWeight: '900', color: '#0F2747', marginBottom: 2 },
  secSub: { fontSize: 12, color: '#64748B', marginBottom: 14 },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: '#0F172A' },
  row3: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  row2: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  fallbackChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, borderWidth: 1, borderColor: '#CBD5E1', backgroundColor: '#FFFFFF' },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingVertical: 4 },
  checkbox: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: '#94A3B8',
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center'
  },
  radioCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 14,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  },
  radioDotOuter: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    borderColor: '#94A3B8',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2
  },
  radioDotInner: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#0D9488' },
  addonGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  addonCard: {
    flex: 1,
    minWidth: 190,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC'
  },
  corePill: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F1F5F9'
  },
  previewBox: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
    marginBottom: 14
  },
  previewChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF'
  },
  moduleGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  moduleCell: { width: '48%' as any, minWidth: 220, paddingVertical: 2 }
});
