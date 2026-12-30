import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Switch,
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
import type { Account, Category, Transaction, TransactionType } from '../types/database';

interface TransactionDetailModalProps {
  visible: boolean;
  transaction: Transaction | null;
  accounts: Account[];
  categories: Category[];
  onClose: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}

function normalizeMerchantPattern(raw: string): string {
  return raw
    .replace(/[#*]\s*[A-Za-z0-9-]+$/g, '')
    .replace(/\b\d{4,}\b/g, '')
    .trim();
}

export function TransactionDetailModal({
  visible,
  transaction,
  accounts,
  categories,
  onClose,
  onSaved,
  onDeleted,
}: TransactionDetailModalProps) {
  const [merchantClean, setMerchantClean] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [currency, setCurrency] = useState('MYR');
  const [dateInput, setDateInput] = useState('');
  const [timeInput, setTimeInput] = useState('');
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [txType, setTxType] = useState<TransactionType>('expense');
  const [accountId, setAccountId] = useState<string>('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [alwaysApplyRule, setAlwaysApplyRule] = useState(false);

  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [imageStoragePath, setImageStoragePath] = useState<string | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!transaction || !visible) {
      setSignedUrl(null);
      setImageStoragePath(null);
      return;
    }

    setMerchantClean(transaction.merchant_clean);
    setAmountInput((transaction.amount_cents / 100).toFixed(2));
    setCurrency(transaction.currency.toUpperCase());
    const txDate = new Date(transaction.transacted_at);
    const validDate = Number.isNaN(txDate.getTime()) ? new Date() : txDate;
    setDateInput(toLocalDateInput(validDate));
    setTimeInput(toLocalTimeInput(validDate));
    setTxType(transaction.type);
    setAccountId(transaction.account_id);
    setCategoryId(transaction.category_id);
    setNotes(transaction.notes ?? '');
    setAlwaysApplyRule(false);
    setErrorMsg(null);

    if (transaction.ingestion_log_id) {
      const logId = transaction.ingestion_log_id;
      (async () => {
        setLoadingImage(true);
        try {
          const { data } = await supabase
            .from('raw_ingestion_logs')
            .select('image_storage_path')
            .eq('id', logId)
            .maybeSingle();
          const path = data?.image_storage_path ?? null;
          setImageStoragePath(path);
          if (path) {
            const { data: urlData } = await supabase.storage
              .from('receipts')
              .createSignedUrl(path, 3600);
            setSignedUrl(urlData?.signedUrl ?? null);
          }
        } finally {
          setLoadingImage(false);
        }
      })();
    }
  }, [transaction, visible]);

  if (!transaction) return null;

  const filteredCategories = categories.filter((c) => c.type === txType);

  async function handleSave() {
    if (!transaction) return;
    setErrorMsg(null);
    const parsedAmount = Number.parseFloat(amountInput);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      const msg = 'Please enter a valid positive amount (e.g. 12.50).';
      setErrorMsg(msg);
      Alert.alert('Invalid Amount', msg);
      return;
    }
    const cleanName = merchantClean.trim();
    if (!cleanName) {
      const msg = 'Please enter a merchant name.';
      setErrorMsg(msg);
      Alert.alert('Missing Merchant', msg);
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
      const amountCents = Math.round(parsedAmount * 100);
      const { error: updateErr } = await supabase
        .from('transactions')
        .update({
          merchant_clean: cleanName,
          amount_cents: amountCents,
          currency,
          type: txType,
          account_id: accountId || transaction.account_id,
          category_id: categoryId,
          transacted_at: transactedAtIso,
          notes: notes.trim() || null,
          needs_review: false,
        })
        .eq('id', transaction.id);

      if (updateErr) throw updateErr;

      if (alwaysApplyRule && categoryId) {
        const pattern = normalizeMerchantPattern(
          transaction.merchant_raw ?? cleanName,
        );
        if (pattern) {
          const { error: ruleErr } = await supabase.from('merchant_rules').insert({
            user_id: transaction.user_id,
            match_type: 'contains',
            match_pattern: pattern,
            clean_merchant_name: cleanName,
            assign_category_id: categoryId,
            assign_type: txType,
            priority: 10,
          });
          if (ruleErr) throw ruleErr;
        }
      }

      onSaved();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save changes';
      setErrorMsg(msg);
      Alert.alert('Save Error', msg);
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!transaction) return;
    setDeleting(true);
    try {
      if (imageStoragePath) {
        await supabase.storage.from('receipts').remove([imageStoragePath]);
      }
      const { error } = await supabase
        .from('transactions')
        .delete()
        .eq('id', transaction.id);
      if (error) throw error;

      onDeleted();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete';
      Alert.alert('Delete Error', msg);
    } finally {
      setDeleting(false);
    }
  }

  function handleDeletePress() {
    Alert.alert(
      'Delete Transaction',
      'This will permanently delete the transaction and its receipt image.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: confirmDelete },
      ],
    );
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <Pressable onPress={onClose}>
            <Text style={styles.cancelText}>Close</Text>
          </Pressable>
          <Text style={styles.headerTitle}>Transaction Details</Text>
          <Pressable onPress={handleSave} disabled={saving}>
            <Text style={[styles.saveText, saving && styles.disabledText]}>
              {saving ? 'Saving...' : 'Save'}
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

          <Text style={styles.label}>Merchant / Counterparty</Text>
          <TextInput
            style={styles.input}
            value={merchantClean}
            onChangeText={setMerchantClean}
            placeholder="Merchant name"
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
          <View style={styles.categoryWrap}>
            {SUPPORTED_CURRENCIES.map((cur) => {
              const selected = cur === currency;
              return (
                <Pressable
                  key={cur}
                  style={[styles.catChip, selected && styles.catChipActive]}
                  onPress={() => setCurrency(cur)}
                >
                  <Text
                    style={[
                      styles.catChipText,
                      selected && styles.catChipTextActive,
                    ]}
                  >
                    {cur}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.label}>Account</Text>
          <View style={styles.categoryWrap}>
            {accounts.map((acc) => {
              const selected = acc.id === accountId;
              return (
                <Pressable
                  key={acc.id}
                  style={[styles.catChip, selected && styles.catChipActive]}
                  onPress={() => setAccountId(acc.id)}
                >
                  <Text
                    style={[
                      styles.catChipText,
                      selected && styles.catChipTextActive,
                    ]}
                  >
                    {acc.name} ({(acc.currency ?? 'MYR').toUpperCase()})
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.label}>Category</Text>
          <View style={styles.categoryWrap}>
            {filteredCategories.map((cat) => {
              const selected = cat.id === categoryId;
              return (
                <Pressable
                  key={cat.id}
                  style={[styles.catChip, selected && styles.catChipActive]}
                  onPress={() => setCategoryId(cat.id)}
                >
                  <Text
                    style={[
                      styles.catChipText,
                      selected && styles.catChipTextActive,
                    ]}
                  >
                    {cat.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {categoryId && (
            <View style={styles.ruleRow}>
              <View style={styles.ruleTextWrap}>
                <Text style={styles.ruleTitle}>Always categorize this merchant</Text>
                <Text style={styles.ruleSub}>
                  Creates a rule for "{normalizeMerchantPattern(transaction.merchant_raw ?? merchantClean)}"
                </Text>
              </View>
              <Switch
                value={alwaysApplyRule}
                onValueChange={setAlwaysApplyRule}
                trackColor={{ false: '#334155', true: '#10B981' }}
              />
            </View>
          )}

          <Text style={styles.label}>Notes</Text>
          <TextInput
            style={[styles.input, styles.notesInput]}
            value={notes}
            onChangeText={setNotes}
            placeholder="Optional notes"
            placeholderTextColor="#64748B"
            multiline
          />

          <View style={styles.metaBox}>
            {transaction.merchant_raw && (
              <Text style={styles.metaLine}>Raw Text: {transaction.merchant_raw}</Text>
            )}
            {transaction.reference_no && (
              <Text style={styles.metaLine}>Ref No: {transaction.reference_no}</Text>
            )}
            {transaction.confidence_score !== null && (
              <Text style={styles.metaLine}>
                AI Confidence: {Math.round(transaction.confidence_score * 100)}%
              </Text>
            )}
          </View>

          {loadingImage ? (
            <ActivityIndicator color="#10B981" style={{ marginVertical: 16 }} />
          ) : signedUrl ? (
            <View style={styles.receiptBox}>
              <Text style={styles.label}>Original Receipt</Text>
              <Image
                source={{ uri: signedUrl }}
                style={styles.receiptImage}
                resizeMode="contain"
              />
            </View>
          ) : null}

          <Pressable
            style={[styles.deleteBtn, deleting && styles.disabledBtn]}
            onPress={handleDeletePress}
            disabled={deleting}
          >
            <Text style={styles.deleteBtnText}>
              {deleting ? 'Deleting...' : 'Delete Transaction'}
            </Text>
          </Pressable>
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
  categoryWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  catChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
  },
  catChipActive: {
    backgroundColor: '#10B981',
    borderColor: '#10B981',
  },
  catChipText: {
    color: '#CBD5E1',
    fontSize: 13,
    fontWeight: '500',
  },
  catChipTextActive: {
    color: '#022C22',
    fontWeight: '700',
  },
  ruleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#1E293B',
    borderRadius: 12,
    padding: 14,
    marginTop: 14,
    borderWidth: 1,
    borderColor: '#334155',
  },
  ruleTextWrap: {
    flex: 1,
    marginRight: 12,
  },
  ruleTitle: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '600',
  },
  ruleSub: {
    color: '#94A3B8',
    fontSize: 12,
    marginTop: 2,
  },
  metaBox: {
    backgroundColor: '#1E293B',
    borderRadius: 12,
    padding: 14,
    marginTop: 16,
    gap: 4,
  },
  metaLine: {
    color: '#94A3B8',
    fontSize: 12,
  },
  receiptBox: {
    marginTop: 12,
  },
  receiptImage: {
    width: '100%',
    height: 280,
    borderRadius: 12,
    backgroundColor: '#020617',
  },
  deleteBtn: {
    marginTop: 24,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#EF4444',
    alignItems: 'center',
  },
  disabledBtn: {
    opacity: 0.5,
  },
  deleteBtnText: {
    color: '#F87171',
    fontSize: 15,
    fontWeight: '700',
  },
});
