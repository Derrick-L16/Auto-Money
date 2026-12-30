import React, { useMemo, useState } from 'react';
import {
  Alert,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { convertCents, formatMoney } from '../lib/fx';
import type { Account, Category, Transaction } from '../types/database';

interface AnalyticsModalProps {
  visible: boolean;
  transactions: Transaction[];
  accounts: Account[];
  selectedAccountIds: string[];
  onChangeSelectedAccounts: (ids: string[]) => void;
  categories: Record<string, Category>;
  baseCurrency: string;
  ratesToBase: Record<string, number>;
  onClose: () => void;
}

function escapeCsv(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function AnalyticsModal({
  visible,
  transactions,
  accounts,
  selectedAccountIds,
  onChangeSelectedAccounts,
  categories,
  baseCurrency,
  ratesToBase,
  onClose,
}: AnalyticsModalProps) {
  const [monthOffset, setMonthOffset] = useState(0);
  const [convertToMain, setConvertToMain] = useState(false);

  const selectedNativeCurrency = useMemo(() => {
    if (selectedAccountIds.length === 0) return null;
    const selectedAccounts = accounts.filter((a) =>
      selectedAccountIds.includes(a.id),
    );
    const currencies = Array.from(
      new Set(
        selectedAccounts.map((a) => (a.currency ?? baseCurrency).toUpperCase()),
      ),
    );
    return currencies.length === 1 && currencies[0] !== baseCurrency
      ? currencies[0]
      : null;
  }, [accounts, selectedAccountIds, baseCurrency]);

  const displayCurrency =
    selectedNativeCurrency && !convertToMain
      ? selectedNativeCurrency
      : baseCurrency;

  function toggleAccount(id: string) {
    if (selectedAccountIds.includes(id)) {
      onChangeSelectedAccounts(selectedAccountIds.filter((x) => x !== id));
    } else {
      onChangeSelectedAccounts([...selectedAccountIds, id]);
    }
  }

  const targetDate = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  }, [monthOffset]);

  const monthLabel = targetDate.toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });

  const monthTransactions = useMemo(() => {
    const m = targetDate.getMonth();
    const y = targetDate.getFullYear();
    return transactions.filter((tx) => {
      const d = new Date(tx.transacted_at);
      if (d.getMonth() !== m || d.getFullYear() !== y) return false;
      if (
        selectedAccountIds.length > 0 &&
        !selectedAccountIds.includes(tx.account_id)
      ) {
        return false;
      }
      return true;
    });
  }, [transactions, targetDate, selectedAccountIds]);

  const { incomeCents, expenseCents, breakdown } = useMemo(() => {
    let income = 0;
    let expense = 0;
    const byCat: Record<string, number> = {};

    for (const tx of monthTransactions) {
      let amount = tx.amount_cents;
      if (tx.currency.toUpperCase() !== displayCurrency) {
        const inBase = convertCents(
          tx.amount_cents,
          tx.currency,
          baseCurrency,
          ratesToBase,
        );
        if (displayCurrency === baseCurrency) {
          amount = inBase;
        } else {
          const targetRate = ratesToBase[displayCurrency] ?? 1;
          amount = Math.round(inBase / targetRate);
        }
      }
      if (tx.type === 'income') {
        income += amount;
      } else if (tx.type === 'expense') {
        expense += amount;
        const key = tx.category_id ?? '__uncategorized__';
        byCat[key] = (byCat[key] ?? 0) + amount;
      }
    }

    const items = Object.entries(byCat)
      .map(([catId, cents]) => {
        const cat = catId === '__uncategorized__' ? undefined : categories[catId];
        return {
          catId,
          name: cat?.name ?? 'Uncategorized',
          color: cat?.color_hex ?? '#64748B',
          budgetCents: cat?.monthly_budget_cents ?? null,
          cents,
        };
      })
      .sort((a, b) => b.cents - a.cents);

    return { incomeCents: income, expenseCents: expense, breakdown: items };
  }, [monthTransactions, categories, displayCurrency, baseCurrency, ratesToBase]);

  async function handleExportCsv() {
    if (monthTransactions.length === 0) {
      Alert.alert('No Data', `No transactions in ${monthLabel} to export.`);
      return;
    }

    const header = [
      'Date',
      'Type',
      'Merchant',
      'Category',
      'Amount',
      'Currency',
      'Reference',
      'Notes',
    ].join(',');

    const rows = monthTransactions.map((tx) => {
      const catName = tx.category_id
        ? categories[tx.category_id]?.name ?? 'Uncategorized'
        : 'Uncategorized';
      return [
        escapeCsv(tx.transacted_at),
        escapeCsv(tx.type),
        escapeCsv(tx.merchant_clean),
        escapeCsv(catName),
        (tx.amount_cents / 100).toFixed(2),
        escapeCsv(tx.currency),
        escapeCsv(tx.reference_no ?? ''),
        escapeCsv(tx.notes ?? ''),
      ].join(',');
    });

    const csv = [header, ...rows].join('\n');
    const yearMonth = `${targetDate.getFullYear()}-${String(
      targetDate.getMonth() + 1,
    ).padStart(2, '0')}`;
    const filename = `automoney-${yearMonth}.csv`;

    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      return;
    }

    try {
      await Share.share({
        title: filename,
        message: csv,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed';
      Alert.alert('Export Error', msg);
    }
  }

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <Pressable onPress={onClose}>
            <Text style={styles.closeText}>Done</Text>
          </Pressable>
          <Text style={styles.headerTitle}>Summary</Text>
          <Pressable onPress={handleExportCsv}>
            <Text style={styles.exportText}>Export CSV</Text>
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.monthRow}>
            <Pressable
              style={styles.monthBtn}
              onPress={() => setMonthOffset((m) => m - 1)}
            >
              <Text style={styles.monthBtnText}>‹ Prev</Text>
            </Pressable>
            <Text style={styles.monthLabel}>{monthLabel}</Text>
            <Pressable
              style={[styles.monthBtn, monthOffset >= 0 && styles.monthBtnDisabled]}
              onPress={() => setMonthOffset((m) => Math.min(0, m + 1))}
              disabled={monthOffset >= 0}
            >
              <Text style={styles.monthBtnText}>Next ›</Text>
            </Pressable>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.accFilterRow}
          >
            <Pressable
              style={[
                styles.accPill,
                selectedAccountIds.length === 0 && styles.accPillActive,
              ]}
              onPress={() => onChangeSelectedAccounts([])}
            >
              <Text
                style={[
                  styles.accPillText,
                  selectedAccountIds.length === 0 && styles.accPillTextActive,
                ]}
              >
                All Accounts
              </Text>
            </Pressable>
            {accounts.map((acc) => {
              const selected = selectedAccountIds.includes(acc.id);
              return (
                <Pressable
                  key={acc.id}
                  style={[styles.accPill, selected && styles.accPillActive]}
                  onPress={() => toggleAccount(acc.id)}
                >
                  <Text
                    style={[
                      styles.accPillText,
                      selected && styles.accPillTextActive,
                    ]}
                  >
                    {acc.name} ({(acc.currency ?? 'MYR').toUpperCase()})
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={styles.summaryCard}>
            <Text style={styles.summaryCurrencyHeader}>
              Total ({displayCurrency})
            </Text>
            <View style={styles.summaryRow}>
              <View style={styles.summaryCol}>
                <Text style={styles.summaryLabel}>Income</Text>
                <Text style={[styles.summaryVal, styles.incomeText]}>
                  {(incomeCents / 100).toFixed(2)}
                </Text>
              </View>
              <View style={styles.summaryCol}>
                <Text style={styles.summaryLabel}>Expenses</Text>
                <Text style={[styles.summaryVal, styles.expenseText]}>
                  {(expenseCents / 100).toFixed(2)}
                </Text>
              </View>
              <View style={styles.summaryCol}>
                <Text style={styles.summaryLabel}>Net</Text>
                <Text style={styles.summaryVal}>
                  {((incomeCents - expenseCents) / 100).toFixed(2)}
                </Text>
              </View>
            </View>
            {selectedNativeCurrency && (
              <Pressable
                style={styles.fxToggleBtn}
                onPress={() => setConvertToMain((prev) => !prev)}
              >
                <Text style={styles.fxToggleText}>
                  {convertToMain
                    ? `Showing in ${baseCurrency} • Tap for ${selectedNativeCurrency}`
                    : `Showing in ${selectedNativeCurrency} • Convert to ${baseCurrency}`}
                </Text>
              </Pressable>
            )}
          </View>

          <Text style={styles.sectionTitle}>Expenses by Category</Text>

          {breakdown.length === 0 ? (
            <Text style={styles.emptyText}>
              No expenses recorded for {monthLabel}.
            </Text>
          ) : (
            breakdown.map((item) => {
              const sharePct =
                expenseCents > 0 ? Math.round((item.cents / expenseCents) * 100) : 0;
              const budgetRatio =
                item.budgetCents && item.budgetCents > 0
                  ? item.cents / item.budgetCents
                  : null;
              const barPct =
                budgetRatio !== null
                  ? Math.min(100, Math.round(budgetRatio * 100))
                  : sharePct;
              const overBudget = budgetRatio !== null && budgetRatio > 1;

              return (
                <View key={item.catId} style={styles.catCard}>
                  <View style={styles.catTop}>
                    <View style={styles.catNameRow}>
                      <View
                        style={[styles.dot, { backgroundColor: item.color }]}
                      />
                      <Text style={styles.catName}>{item.name}</Text>
                    </View>
                    <Text style={styles.catAmount}>
                      {formatMoney(item.cents, displayCurrency)}
                    </Text>
                  </View>

                  <View style={styles.barTrack}>
                    <View
                      style={[
                        styles.barFill,
                        {
                          width: `${barPct}%`,
                          backgroundColor: overBudget ? '#EF4444' : item.color,
                        },
                      ]}
                    />
                  </View>

                  <Text style={styles.catSub}>
                    {item.budgetCents
                      ? `${barPct}% of ${formatMoney(item.budgetCents, baseCurrency)} budget`
                      : `${sharePct}% of monthly spend`}
                  </Text>
                </View>
              );
            })
          )}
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
    color: '#94A3B8',
    fontSize: 15,
    fontWeight: '600',
  },
  exportText: {
    color: '#10B981',
    fontSize: 14,
    fontWeight: '700',
  },
  content: {
    paddingHorizontal: 24,
    paddingTop: 18,
    paddingBottom: 40,
  },
  monthRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  monthBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
  },
  monthBtnDisabled: {
    opacity: 0.4,
  },
  monthBtnText: {
    color: '#CBD5E1',
    fontSize: 13,
    fontWeight: '600',
  },
  monthLabel: {
    color: '#F8FAFC',
    fontSize: 16,
    fontWeight: '700',
  },
  accFilterRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
  },
  accPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
  },
  accPillActive: {
    backgroundColor: '#064E3B',
    borderColor: '#10B981',
  },
  accPillText: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '600',
  },
  accPillTextActive: {
    color: '#10B981',
  },
  summaryCard: {
    backgroundColor: '#1E293B',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
    marginBottom: 20,
  },
  summaryCurrencyHeader: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 8,
  },
  summaryRow: {
    flexDirection: 'row',
  },
  fxToggleBtn: {
    marginTop: 12,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: '#334155',
    alignSelf: 'flex-start',
  },
  fxToggleText: {
    color: '#10B981',
    fontSize: 11,
    fontWeight: '600',
  },
  summaryCol: {
    flex: 1,
  },
  summaryLabel: {
    color: '#94A3B8',
    fontSize: 12,
    marginBottom: 4,
  },
  summaryVal: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '700',
  },
  incomeText: {
    color: '#10B981',
  },
  expenseText: {
    color: '#F87171',
  },
  sectionTitle: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 12,
  },
  emptyText: {
    color: '#64748B',
    fontSize: 14,
    textAlign: 'center',
    marginTop: 24,
  },
  catCard: {
    backgroundColor: '#1E293B',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#334155',
  },
  catTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  catNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  catName: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '600',
  },
  catAmount: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '700',
  },
  barTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: '#0F172A',
    overflow: 'hidden',
  },
  barFill: {
    height: 6,
    borderRadius: 3,
  },
  catSub: {
    color: '#94A3B8',
    fontSize: 11,
    marginTop: 6,
  },
});
