import React, { useEffect, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { DatePickerModal } from './DatePickerModal';
import {
  parseLocalDateTimeToIso,
  toLocalDateInput,
  toLocalTimeInput,
} from '../lib/dateInput';
import { SUPPORTED_CURRENCIES } from '../lib/fx';
import { supabase } from '../lib/supabase';
import type { Account, Category, TransactionType } from '../types/database';

interface QuickAddModalProps {
  visible: boolean;
  accounts: Account[];
  categories: Category[];
  onClose: () => void;
  onCreated: () => void;
}

export function QuickAddModal({
  visible,
  accounts,
  categories,
  onClose,
  onCreated,
}: QuickAddModalProps) {
  const [txType, setTxType] = useState<TransactionType>('expense');
  const [merchant, setMerchant] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [currency, setCurrency] = useState('MYR');
  const [dateInput, setDateInput] = useState('');
  const [timeInput, setTimeInput] = useState('');
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    const now = new Date();
    setTxType('expense');
    setMerchant('');
    setAmountInput('');
    setDateInput(toLocalDateInput(now));
    setTimeInput(toLocalTimeInput(now));
    setCategoryId(null);
    setNotes('');
    setErrorMsg(null);
    const defaultAcc = accounts.find((a) => a.is_default) ?? accounts[0];
    setAccountId(defaultAcc?.id ?? null);
    setCurrency((defaultAcc?.currency ?? 'MYR').toUpperCase());
  }, [visible, accounts]);

  const filteredCategories = categories.filter((c) => c.type === txType);

  async function handleSave() {
    setErrorMsg(null);
    const parsedAmount = Number.parseFloat(amountInput);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      const msg = 'Please enter a valid positive amount (e.g. 12.50).';
      setErrorMsg(msg);
      Alert.alert('Invalid Amount', msg);
      return;
    }
    const cleanMerchant = merchant.trim();
    if (!cleanMerchant) {
      const msg = 'Please enter a merchant or description.';
      setErrorMsg(msg);
      Alert.alert('Missing Description', msg);
      return;
    }
    if (!accountId) {
      const msg = 'Please create or select an account first.';
      setErrorMsg(msg);
      Alert.alert('No Account', msg);
      return;
    }
    const transactedAtIso = parseLocalDateTimeToIso(dateInput, timeInput);
    if (!transactedAtIso) {
      const msg = 'Invalid date or time. Use YYYY-MM-DD and HH:MM (24-hour).';
      setErrorMsg(msg);
      Alert.alert('Invalid Date', msg);
      return;
    }

    setSaving(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { error } = await supabase.from('transactions').insert({
        user_id: user.id,
        account_id: accountId,
        category_id: categoryId,
        amount_cents: Math.round(parsedAmount * 100),
        currency,
        type: txType,
        status: 'settled',
        merchant_clean: cleanMerchant,
        merchant_raw: cleanMerchant,
        transacted_at: transactedAtIso,
        needs_review: false,
        notes: notes.trim() || null,
      });

      if (error) throw error;
      onCreated();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add transaction';
      setErrorMsg(msg);
      Alert.alert('Save Error', msg);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <Pressable onPress={onClose}>
            <Text style={styles.cancelText}>Cancel</Text>
          </Pressable>
          <Text style={styles.headerTitle}>Quick Add</Text>
          <Pressable onPress={handleSave} disabled={saving}>
            <Text style={[styles.saveText, saving && styles.disabledText]}>
              {saving ? 'Saving...' : 'Add'}
            </Text>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          {errorMsg && (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{errorMsg}</Text>
            </View>
          )}

          <View style={styles.typeRow}>
            {(['expense', 'income', 'transfer'] as TransactionType[]).map((t) => (
              <Pressable
                key={t}
                style={[styles.typeChip, txType === t && styles.typeChipActive]}
                onPress={() => {
                  setTxType(t);
                  setCategoryId(null);
                }}
              >
                <Text
                  style={[
                    styles.typeChipText,
                    txType === t && styles.typeChipTextActive,
                  ]}
                >
                  {t.toUpperCase()}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.label}>Amount ({currency})</Text>
          <TextInput
            style={styles.input}
            value={amountInput}
            onChangeText={setAmountInput}
            keyboardType="decimal-pad"
            placeholder="0.00"
            placeholderTextColor="#64748B"
          />

          <Text style={styles.label}>Currency</Text>
          <View style={styles.chipWrap}>
            {SUPPORTED_CURRENCIES.map((cur) => {
              const selected = cur === currency;
              return (
                <Pressable
                  key={cur}
                  style={[styles.chip, selected && styles.chipActive]}
                  onPress={() => setCurrency(cur)}
                >
                  <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                    {cur}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.label}>Merchant / Description</Text>
          <TextInput
            style={styles.input}
            value={merchant}
            onChangeText={setMerchant}
            placeholder="e.g., Nasi Lemak Stall, Cash"
            placeholderTextColor="#64748B"
          />

          <Text style={styles.label}>Date & Time</Text>
          <View style={styles.dateRow}>
            <TextInput
              style={[styles.input, styles.dateInput]}
              value={dateInput}
              onChangeText={setDateInput}
              placeholder="YYYY-MM-DD"
              placeholderTextColor="#64748B"
            />
            <TextInput
              style={[styles.input, styles.timeInput]}
              value={timeInput}
              onChangeText={setTimeInput}
              placeholder="HH:MM"
              placeholderTextColor="#64748B"
            />
            <Pressable
              style={styles.todayBtn}
              onPress={() => setDatePickerOpen(true)}
            >
              <Text style={styles.todayBtnText}>Calendar</Text>
            </Pressable>
          </View>

          <Text style={styles.label}>Account</Text>
          <View style={styles.chipWrap}>
            {accounts.map((acc) => {
              const selected = acc.id === accountId;
              return (
                <Pressable
                  key={acc.id}
                  style={[styles.chip, selected && styles.chipActive]}
                  onPress={() => {
                    setAccountId(acc.id);
                    if (acc.currency) setCurrency(acc.currency.toUpperCase());
                  }}
                >
                  <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                    {acc.name} ({(acc.currency ?? 'MYR').toUpperCase()})
                    {acc.last_four ? ` ••${acc.last_four}` : ''}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.label}>Category</Text>
          <View style={styles.chipWrap}>
            {filteredCategories.map((cat) => {
              const selected = cat.id === categoryId;
              return (
                <Pressable
                  key={cat.id}
                  style={[styles.chip, selected && styles.chipActive]}
                  onPress={() => setCategoryId(cat.id)}
                >
                  <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                    {cat.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.label}>Notes</Text>
          <TextInput
            style={[styles.input, styles.notesInput]}
            value={notes}
            onChangeText={setNotes}
            placeholder="Optional notes"
            placeholderTextColor="#64748B"
            multiline
          />
        </ScrollView>

        <DatePickerModal
          visible={datePickerOpen}
          value={dateInput}
          onSelect={(d) => setDateInput(d)}
          onClose={() => setDatePickerOpen(false)}
        />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0F172A',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#1E293B',
  },
  headerTitle: {
    color: '#F8FAFC',
    fontSize: 16,
    fontWeight: '700',
  },
  cancelText: {
    color: '#94A3B8',
    fontSize: 15,
  },
  saveText: {
    color: '#10B981',
    fontSize: 15,
    fontWeight: '700',
  },
  disabledText: {
    opacity: 0.5,
  },
  content: {
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 40,
  },
  typeRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
  },
  typeChip: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
  },
  typeChipActive: {
    backgroundColor: '#064E3B',
    borderColor: '#10B981',
  },
  typeChipText: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '700',
  },
  typeChipTextActive: {
    color: '#10B981',
  },
  label: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: 6,
    marginTop: 12,
  },
  input: {
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: '#F8FAFC',
    fontSize: 15,
  },
  notesInput: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
  dateRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  dateInput: {
    flex: 1.4,
  },
  timeInput: {
    flex: 0.9,
  },
  todayBtn: {
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  todayBtnText: {
    color: '#10B981',
    fontSize: 13,
    fontWeight: '700',
  },
  errorBox: {
    backgroundColor: '#450A0A',
    borderWidth: 1,
    borderColor: '#EF4444',
    borderRadius: 10,
    padding: 12,
    marginBottom: 14,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 13,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
  },
  chipActive: {
    backgroundColor: '#10B981',
    borderColor: '#10B981',
  },
  chipText: {
    color: '#CBD5E1',
    fontSize: 13,
    fontWeight: '500',
  },
  chipTextActive: {
    color: '#022C22',
    fontWeight: '700',
  },
});
