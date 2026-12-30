import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useShareIntent } from 'expo-share-intent';
import { AccountsModal } from '../components/AccountsModal';
import { AnalyticsModal } from '../components/AnalyticsModal';
import { QuickAddModal } from '../components/QuickAddModal';
import { TransactionDetailModal } from '../components/TransactionDetailModal';
import { convertCents, fetchRatesToBase, formatMoney } from '../lib/fx';
import { ingestScreenshotUri } from '../lib/imagePipeline';
import { supabase } from '../lib/supabase';
import type { Account, Category, Transaction } from '../types/database';

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDayLabel(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const now = new Date();
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

  const shortDate = date.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  if (dayKey === todayKey) return `Today • ${shortDate}`;
  if (dayKey === yesterdayKey) return `Yesterday • ${shortDate}`;
  return shortDate;
}

export function HomeScreen() {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Record<string, Category>>({});
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('MYR');
  const [ratesToBase, setRatesToBase] = useState<Record<string, number>>({ MYR: 1 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [bannerText, setBannerText] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'review'>('all');
  const [selectedTx, setSelectedTx] = useState<Transaction | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [convertToMain, setConvertToMain] = useState(false);

  function toggleAccountFilter(id: string) {
    setSelectedAccountIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  const loadData = useCallback(async () => {
    const [
      { data: txData, error: txErr },
      { data: catData, error: catErr },
      { data: accData, error: accErr },
      { data: profData },
    ] = await Promise.all([
      supabase
        .from('transactions')
        .select('*')
        .order('transacted_at', { ascending: false })
        .limit(100),
      supabase.from('categories').select('*'),
      supabase
        .from('accounts')
        .select('*')
        .eq('is_active', true)
        .order('is_default', { ascending: false }),
      supabase.from('profiles').select('base_currency').maybeSingle(),
    ]);

    const userBase = (profData?.base_currency ?? 'MYR').toUpperCase();
    setBaseCurrency(userBase);
    fetchRatesToBase(userBase).then(setRatesToBase);

    if (txErr) {
      Alert.alert('Load Error', txErr.message);
    } else if (txData) {
      setTransactions(txData as Transaction[]);
    }

    if (!catErr && catData) {
      const map: Record<string, Category> = {};
      for (const cat of catData as Category[]) {
        map[cat.id] = cat;
      }
      setCategories(map);
    }

    if (!accErr && accData) {
      setAccounts(accData as Account[]);
    }
  }, []);

  useEffect(() => {
    loadData().finally(() => setLoading(false));
  }, [loadData]);

  async function handleRefresh() {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  }

  const processReceiptUri = useCallback(
    async (uri: string, exifDate?: string | null) => {
      setUploading(true);
      setBannerText(null);
      try {
        const response = await ingestScreenshotUri(uri, exifDate ?? null);

        if (response.status === 'created') {
          const amount = formatMoney(
            response.transaction.amount_cents,
            response.transaction.currency,
          );
          setBannerText(
            `Logged: ${response.transaction.merchant_clean} (${amount})${
              response.needs_review ? ' • Needs Review' : ''
            }`,
          );
          await loadData();
        } else if (response.status === 'duplicate') {
          setBannerText('Duplicate screenshot skipped — already recorded.');
        } else {
          setBannerText(`Not a receipt: ${response.reason}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Upload failed';
        setBannerText(`Upload Error: ${msg}`);
        Alert.alert('Upload Error', msg);
      } finally {
        setUploading(false);
      }
    },
    [loadData],
  );

  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent();

  useEffect(() => {
    if (!hasShareIntent) return;
    const sharedFile = shareIntent.files?.[0];
    if (sharedFile?.path) {
      processReceiptUri(sharedFile.path).finally(() => resetShareIntent());
    } else {
      resetShareIntent();
    }
  }, [hasShareIntent, shareIntent, processReceiptUri, resetShareIntent]);

  async function handlePickScreenshot() {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 1,
      exif: true,
    });

    if (result.canceled || !result.assets[0]) return;

    const asset = result.assets[0];
    const exifDate =
      typeof asset.exif?.DateTimeOriginal === 'string'
        ? asset.exif.DateTimeOriginal
        : null;
    await processReceiptUri(asset.uri, exifDate);
  }

  async function handleSignOut() {
    const { error } = await supabase.auth.signOut();
    if (error) {
      Alert.alert('Sign Out Error', error.message);
    }
  }

  const accountFilteredTransactions = useMemo(
    () =>
      selectedAccountIds.length === 0
        ? transactions
        : transactions.filter((t) => selectedAccountIds.includes(t.account_id)),
    [transactions, selectedAccountIds],
  );

  // Determine if selected account(s) share a single non-base currency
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

  const summaryCurrency =
    selectedNativeCurrency && !convertToMain
      ? selectedNativeCurrency
      : baseCurrency;

  const monthlySummary = useMemo(() => {
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    let incomeCents = 0;
    let expenseCents = 0;

    for (const tx of accountFilteredTransactions) {
      const d = new Date(tx.transacted_at);
      if (d.getMonth() !== currentMonth || d.getFullYear() !== currentYear) {
        continue;
      }
      let amount = tx.amount_cents;
      if (tx.currency.toUpperCase() !== summaryCurrency) {
        const inBase = convertCents(
          tx.amount_cents,
          tx.currency,
          baseCurrency,
          ratesToBase,
        );
        if (summaryCurrency === baseCurrency) {
          amount = inBase;
        } else {
          const targetRate = ratesToBase[summaryCurrency] ?? 1;
          amount = Math.round(inBase / targetRate);
        }
      }
      if (tx.type === 'income') incomeCents += amount;
      if (tx.type === 'expense') expenseCents += amount;
    }

    return {
      incomeCents,
      expenseCents,
      netCents: incomeCents - expenseCents,
    };
  }, [accountFilteredTransactions, summaryCurrency, baseCurrency, ratesToBase]);

  const reviewCount = useMemo(
    () => accountFilteredTransactions.filter((t) => t.needs_review).length,
    [accountFilteredTransactions],
  );

  const visibleTransactions = useMemo(
    () =>
      filterMode === 'review'
        ? accountFilteredTransactions.filter((t) => t.needs_review)
        : accountFilteredTransactions,
    [accountFilteredTransactions, filterMode],
  );

  const groupedSections = useMemo(() => {
    const groups: Record<string, Transaction[]> = {};
    for (const tx of visibleTransactions) {
      const d = new Date(tx.transacted_at);
      const key = Number.isNaN(d.getTime())
        ? 'unknown'
        : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      if (!groups[key]) groups[key] = [];
      groups[key].push(tx);
    }
    return Object.entries(groups).map(([dayKey, data]) => ({
      title: dayKey === 'unknown' ? 'Unknown Date' : formatDayLabel(dayKey),
      data,
    }));
  }, [visibleTransactions]);

  const categoryList = useMemo(() => Object.values(categories), [categories]);

  function renderTransaction({ item }: { item: Transaction }) {
    const category = item.category_id ? categories[item.category_id] : undefined;
    const isIncome = item.type === 'income';
    const isTransfer = item.type === 'transfer';
    const sign = isIncome ? '+' : isTransfer ? '' : '-';
    const isForeign = item.currency.toUpperCase() !== baseCurrency;
    const convertedCents = isForeign
      ? convertCents(item.amount_cents, item.currency, baseCurrency, ratesToBase)
      : item.amount_cents;

    return (
      <Pressable style={styles.txRow} onPress={() => setSelectedTx(item)}>
        <View style={styles.txLeft}>
          <View style={styles.txTitleRow}>
            <Text style={styles.txMerchant} numberOfLines={1}>
              {item.merchant_clean}
            </Text>
            {item.needs_review && (
              <View style={styles.reviewBadge}>
                <Text style={styles.reviewBadgeText}>Review</Text>
              </View>
            )}
          </View>
          <Text style={styles.txMeta}>
            {category?.name ?? 'Uncategorized'} • {formatDate(item.transacted_at)}
          </Text>
        </View>
        <View style={styles.txRight}>
          <Text
            style={[
              styles.txAmount,
              isIncome && styles.incomeText,
              isTransfer && styles.transferText,
            ]}
          >
            {sign}
            {formatMoney(item.amount_cents, item.currency)}
          </Text>
          {isForeign && (
            <Text style={styles.txConverted}>
              ≈ {formatMoney(convertedCents, baseCurrency)}
            </Text>
          )}
        </View>
      </Pressable>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.inner}>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>AutoMoney</Text>
            <Text style={styles.subtitle}>This Month</Text>
          </View>
          <View style={styles.headerActions}>
            <Pressable
              style={styles.signOutBtn}
              onPress={() => setAnalyticsOpen(true)}
            >
              <Text style={styles.signOutText}>Spending</Text>
            </Pressable>
            <Pressable
              style={styles.signOutBtn}
              onPress={() => setAccountsOpen(true)}
            >
              <Text style={styles.signOutText}>Accounts</Text>
            </Pressable>
            <Pressable style={styles.signOutBtn} onPress={handleSignOut}>
              <Text style={styles.signOutText}>Sign Out</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.summaryCard}>
          <View style={styles.summaryRow}>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryLabel}>Income</Text>
              <Text style={[styles.summaryValue, styles.incomeText]}>
                {formatMoney(monthlySummary.incomeCents, summaryCurrency)}
              </Text>
            </View>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryLabel}>Expenses</Text>
              <Text style={[styles.summaryValue, styles.expenseText]}>
                {formatMoney(monthlySummary.expenseCents, summaryCurrency)}
              </Text>
            </View>
            <View style={styles.summaryItem}>
              <Text style={styles.summaryLabel}>Net</Text>
              <Text style={styles.summaryValue}>
                {formatMoney(monthlySummary.netCents, summaryCurrency)}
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

        {accounts.length > 0 && (
          <View style={styles.accFilterWrap}>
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
                onPress={() => setSelectedAccountIds([])}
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
                    onPress={() => toggleAccountFilter(acc.id)}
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
          </View>
        )}

      {bannerText && (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>{bannerText}</Text>
        </View>
      )}

      <View style={styles.feedContainer}>
        <View style={styles.feedHeader}>
          <Text style={styles.sectionTitle}>Transactions</Text>
          <View style={styles.filterRow}>
            <Pressable
              style={[styles.filterPill, filterMode === 'all' && styles.filterPillActive]}
              onPress={() => setFilterMode('all')}
            >
              <Text
                style={[
                  styles.filterText,
                  filterMode === 'all' && styles.filterTextActive,
                ]}
              >
                All
              </Text>
            </Pressable>
            <Pressable
              style={[
                styles.filterPill,
                filterMode === 'review' && styles.filterPillActive,
              ]}
              onPress={() => setFilterMode('review')}
            >
              <Text
                style={[
                  styles.filterText,
                  filterMode === 'review' && styles.filterTextActive,
                ]}
              >
                Needs Review ({reviewCount})
              </Text>
            </Pressable>
          </View>
        </View>
        {loading ? (
          <ActivityIndicator color="#10B981" style={{ marginTop: 32 }} />
        ) : (
          <SectionList
            sections={groupedSections}
            keyExtractor={(item) => item.id}
            renderItem={renderTransaction}
            renderSectionFooter={({ section }) => (
              <View style={styles.dayFooter}>
                <View style={styles.dayLine} />
                <Text style={styles.dayLabel}>{section.title}</Text>
                <View style={styles.dayLine} />
              </View>
            )}
            stickySectionHeadersEnabled={false}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleRefresh}
                tintColor="#10B981"
              />
            }
            ListEmptyComponent={
              <Text style={styles.emptyText}>
                {filterMode === 'review'
                  ? 'All caught up! No transactions need review.'
                  : 'No transactions yet. Upload a payment screenshot below to get started.'}
              </Text>
            }
            contentContainerStyle={
              visibleTransactions.length === 0 ? styles.emptyContainer : undefined
            }
          />
        )}
      </View>

      <View style={styles.bottomActions}>
        <Pressable
          style={styles.quickAddBtn}
          onPress={() => setQuickAddOpen(true)}
        >
          <Text style={styles.quickAddText}>+ Quick Add</Text>
        </Pressable>
        <Pressable
          style={[styles.button, uploading && styles.buttonDisabled]}
          onPress={handlePickScreenshot}
          disabled={uploading}
        >
          <Text style={styles.buttonText}>
            {uploading ? 'Analyzing...' : 'Upload Screenshot'}
          </Text>
        </Pressable>
      </View>

      <TransactionDetailModal
        visible={selectedTx !== null}
        transaction={selectedTx}
        accounts={accounts}
        categories={categoryList}
        onClose={() => setSelectedTx(null)}
        onSaved={loadData}
        onDeleted={loadData}
      />

      <QuickAddModal
        visible={quickAddOpen}
        accounts={accounts}
        categories={categoryList}
        onClose={() => setQuickAddOpen(false)}
        onCreated={loadData}
      />

      <AccountsModal
        visible={accountsOpen}
        accounts={accounts}
        onClose={() => setAccountsOpen(false)}
        onChanged={loadData}
      />

      <AnalyticsModal
        visible={analyticsOpen}
        transactions={transactions}
        accounts={accounts}
        selectedAccountIds={selectedAccountIds}
        onChangeSelectedAccounts={setSelectedAccountIds}
        categories={categories}
        baseCurrency={baseCurrency}
        ratesToBase={ratesToBase}
        onClose={() => setAnalyticsOpen(false)}
      />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0F172A',
  },
  inner: {
    flex: 1,
    paddingHorizontal: 24,
    paddingTop: 12,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  title: {
    fontSize: 26,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  subtitle: {
    fontSize: 13,
    color: '#94A3B8',
    marginTop: 2,
  },
  signOutBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
  },
  signOutText: {
    color: '#CBD5E1',
    fontSize: 13,
    fontWeight: '600',
  },
  summaryCard: {
    backgroundColor: '#1E293B',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
    marginBottom: 12,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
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
  accFilterWrap: {
    marginBottom: 12,
  },
  accFilterRow: {
    flexDirection: 'row',
    gap: 8,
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
  summaryItem: {
    flex: 1,
  },
  summaryLabel: {
    fontSize: 12,
    color: '#94A3B8',
    marginBottom: 4,
  },
  summaryValue: {
    fontSize: 15,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  incomeText: {
    color: '#10B981',
  },
  expenseText: {
    color: '#F87171',
  },
  transferText: {
    color: '#94A3B8',
  },
  banner: {
    backgroundColor: '#064E3B',
    borderColor: '#10B981',
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  bannerText: {
    color: '#ECFDF5',
    fontSize: 13,
    fontWeight: '500',
  },
  feedContainer: {
    flex: 1,
  },
  feedHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 6,
  },
  filterPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
  },
  filterPillActive: {
    backgroundColor: '#064E3B',
    borderColor: '#10B981',
  },
  filterText: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '600',
  },
  filterTextActive: {
    color: '#10B981',
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#94A3B8',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  txRow: {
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
  txLeft: {
    flex: 1,
    marginRight: 12,
  },
  txTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  txMerchant: {
    fontSize: 15,
    fontWeight: '600',
    color: '#F8FAFC',
    flexShrink: 1,
  },
  reviewBadge: {
    backgroundColor: '#78350F',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  reviewBadgeText: {
    color: '#FDE68A',
    fontSize: 10,
    fontWeight: '700',
  },
  txMeta: {
    fontSize: 12,
    color: '#94A3B8',
    marginTop: 4,
  },
  txRight: {
    alignItems: 'flex-end',
  },
  txAmount: {
    fontSize: 15,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  txConverted: {
    fontSize: 11,
    color: '#94A3B8',
    marginTop: 2,
  },
  dayFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
    marginBottom: 14,
  },
  dayLine: {
    flex: 1,
    height: 1,
    backgroundColor: '#334155',
  },
  dayLabel: {
    color: '#64748B',
    fontSize: 11,
    fontWeight: '600',
  },
  emptyContainer: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  emptyText: {
    color: '#64748B',
    textAlign: 'center',
    fontSize: 14,
    paddingHorizontal: 24,
  },
  bottomActions: {
    flexDirection: 'row',
    gap: 10,
    marginVertical: 14,
  },
  quickAddBtn: {
    flex: 1,
    backgroundColor: '#1E293B',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
  },
  quickAddText: {
    color: '#F8FAFC',
    fontSize: 15,
    fontWeight: '700',
  },
  button: {
    flex: 1.4,
    backgroundColor: '#10B981',
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: '#022C22',
    fontSize: 15,
    fontWeight: '700',
  },
});
