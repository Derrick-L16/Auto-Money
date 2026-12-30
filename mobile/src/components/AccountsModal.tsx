import React, { useState } from 'react';
import {
  Alert,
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
import { SUPPORTED_CURRENCIES } from '../lib/fx';
import { supabase } from '../lib/supabase';
import type { Account, AccountType } from '../types/database';

interface AccountsModalProps {
  visible: boolean;
  accounts: Account[];
  onClose: () => void;
  onChanged: () => void;
}

const ACCOUNT_TYPES: { value: AccountType; label: string }[] = [
  { value: 'checking', label: 'Bank' },
  { value: 'ewallet', label: 'eWallet' },
  { value: 'credit_card', label: 'Card' },
  { value: 'cash', label: 'Cash' },
];

export function AccountsModal({
  visible,
  accounts,
  onClose,
  onChanged,
}: AccountsModalProps) {
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('ewallet');
  const [currency, setCurrency] = useState<string>('MYR');
  const [institution, setInstitution] = useState('');
  const [lastFour, setLastFour] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleAddAccount() {
    setErrorMsg(null);
    const trimmedName = name.trim();
    if (!trimmedName) {
      const msg = 'Please enter an account name (e.g. Maybank MAE).';
      setErrorMsg(msg);
      Alert.alert('Missing Name', msg);
      return;
    }

    const trimmedFour = lastFour.trim();
    if (trimmedFour && !/^\d{4}$/.test(trimmedFour)) {
      const msg = 'Last 4 digits must be exactly 4 numbers.';
      setErrorMsg(msg);
      Alert.alert('Invalid Digits', msg);
      return;
    }

    setSaving(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      if (isDefault) {
        await supabase
          .from('accounts')
          .update({ is_default: false })
          .eq('user_id', user.id);
      }

      const { error } = await supabase.from('accounts').insert({
        user_id: user.id,
        name: trimmedName,
        account_type: accountType,
        currency,
        institution_name: institution.trim() || null,
        last_four: trimmedFour || null,
        is_default: isDefault || accounts.length === 0,
        is_active: true,
      });

      if (error) throw error;

      setName('');
      setInstitution('');
      setLastFour('');
      setIsDefault(false);
      onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add account';
      setErrorMsg(msg);
      Alert.alert('Account Error', msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleSetDefault(account: Account) {
    try {
      await supabase
        .from('accounts')
        .update({ is_default: false })
        .eq('user_id', account.user_id);

      const { error } = await supabase
        .from('accounts')
        .update({ is_default: true })
        .eq('id', account.id);
      if (error) throw error;
      onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update default';
      Alert.alert('Update Error', msg);
    }
  }

  async function handleArchive(account: Account) {
    if (accounts.length <= 1) {
      Alert.alert('Cannot Archive', 'You need at least one active account.');
      return;
    }
    try {
      const { error } = await supabase
        .from('accounts')
        .update({ is_active: false, is_default: false })
        .eq('id', account.id);
      if (error) throw error;
      onChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to archive account';
      Alert.alert('Archive Error', msg);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <Pressable onPress={onClose}>
            <Text style={styles.closeText}>Done</Text>
          </Pressable>
          <Text style={styles.headerTitle}>Accounts</Text>
          <View style={{ width: 42 }} />
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.sectionTitle}>Your Active Accounts</Text>
          {accounts.map((acc) => (
            <View key={acc.id} style={styles.accRow}>
              <View style={styles.accInfo}>
                <View style={styles.accTitleRow}>
                  <Text style={styles.accName}>{acc.name}</Text>
                  {acc.is_default && (
                    <View style={styles.defaultBadge}>
                      <Text style={styles.defaultBadgeText}>Default</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.accMeta}>
                  {acc.account_type} • {(acc.currency ?? 'MYR').toUpperCase()}
                  {acc.institution_name ? ` • ${acc.institution_name}` : ''}
                  {acc.last_four ? ` • ••${acc.last_four}` : ''}
                </Text>
              </View>
              <View style={styles.accActions}>
                {!acc.is_default && (
                  <Pressable
                    style={styles.smallBtn}
                    onPress={() => handleSetDefault(acc)}
                  >
                    <Text style={styles.smallBtnText}>Set Default</Text>
                  </Pressable>
                )}
                <Pressable
                  style={styles.archiveBtn}
                  onPress={() => handleArchive(acc)}
                >
                  <Text style={styles.archiveBtnText}>Archive</Text>
                </Pressable>
              </View>
            </View>
          ))}

          <Text style={[styles.sectionTitle, { marginTop: 24 }]}>
            Add New Account
          </Text>

          <View style={styles.typeRow}>
            {ACCOUNT_TYPES.map((t) => (
              <Pressable
                key={t.value}
                style={[
                  styles.typeChip,
                  accountType === t.value && styles.typeChipActive,
                ]}
                onPress={() => setAccountType(t.value)}
              >
                <Text
                  style={[
                    styles.typeChipText,
                    accountType === t.value && styles.typeChipTextActive,
                  ]}
                >
                  {t.label}
                </Text>
              </Pressable>
            ))}
          </View>

          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder="Account Name (e.g., Maybank MAE, Wise USD)"
            placeholderTextColor="#64748B"
          />

          <Text style={styles.curLabel}>Account Currency</Text>
          <View style={styles.curRow}>
            {SUPPORTED_CURRENCIES.map((cur) => (
              <Pressable
                key={cur}
                style={[styles.curChip, currency === cur && styles.typeChipActive]}
                onPress={() => setCurrency(cur)}
              >
                <Text
                  style={[
                    styles.typeChipText,
                    currency === cur && styles.typeChipTextActive,
                  ]}
                >
                  {cur}
                </Text>
              </Pressable>
            ))}
          </View>

          <TextInput
            style={styles.input}
            value={institution}
            onChangeText={setInstitution}
            placeholder="Bank / Wallet Provider (optional)"
            placeholderTextColor="#64748B"
          />

          <TextInput
            style={styles.input}
            value={lastFour}
            onChangeText={setLastFour}
            placeholder="Last 4 digits (optional, e.g. 4821)"
            placeholderTextColor="#64748B"
            keyboardType="number-pad"
            maxLength={4}
          />

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Set as fallback default account</Text>
            <Switch
              value={isDefault}
              onValueChange={setIsDefault}
              trackColor={{ false: '#334155', true: '#10B981' }}
            />
          </View>

          {errorMsg && (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{errorMsg}</Text>
            </View>
          )}

          <Pressable
            style={[styles.addBtn, saving && styles.disabledBtn]}
            onPress={handleAddAccount}
            disabled={saving}
          >
            <Text style={styles.addBtnText}>
              {saving ? 'Adding...' : 'Add Account'}
            </Text>
          </Pressable>
        </ScrollView>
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
  closeText: {
    color: '#10B981',
    fontSize: 15,
    fontWeight: '700',
  },
  content: {
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 40,
  },
  sectionTitle: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 10,
  },
  accRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#1E293B',
    borderRadius: 12,
    padding: 14,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#334155',
  },
  accInfo: {
    flex: 1,
    marginRight: 10,
  },
  accTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  accName: {
    color: '#F8FAFC',
    fontSize: 15,
    fontWeight: '600',
  },
  defaultBadge: {
    backgroundColor: '#064E3B',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  defaultBadgeText: {
    color: '#10B981',
    fontSize: 10,
    fontWeight: '700',
  },
  accMeta: {
    color: '#94A3B8',
    fontSize: 12,
    marginTop: 4,
  },
  accActions: {
    flexDirection: 'row',
    gap: 6,
  },
  smallBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: '#334155',
  },
  smallBtnText: {
    color: '#CBD5E1',
    fontSize: 11,
    fontWeight: '600',
  },
  archiveBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#7F1D1D',
  },
  archiveBtnText: {
    color: '#F87171',
    fontSize: 11,
    fontWeight: '600',
  },
  typeRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 12,
  },
  typeChip: {
    flex: 1,
    paddingVertical: 9,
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
  input: {
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: '#F8FAFC',
    fontSize: 15,
    marginBottom: 10,
  },
  curLabel: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  curRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 12,
  },
  curChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 8,
  },
  switchLabel: {
    color: '#CBD5E1',
    fontSize: 14,
  },
  addBtn: {
    backgroundColor: '#10B981',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 8,
  },
  disabledBtn: {
    opacity: 0.6,
  },
  addBtnText: {
    color: '#022C22',
    fontSize: 15,
    fontWeight: '700',
  },
  errorBox: {
    backgroundColor: '#450A0A',
    borderWidth: 1,
    borderColor: '#EF4444',
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 13,
  },
});
