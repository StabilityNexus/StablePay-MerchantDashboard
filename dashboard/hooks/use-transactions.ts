"use client";

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { parseUnits } from 'viem';
import { transactionService } from '@/lib/transaction-service';
import type { TransactionEvent, NetworkCursorResult } from '@/lib/transaction-service';
import { useWallet } from './use-wallet';
import { useProtocol } from './use-protocol';
import { DEFAULT_PROTOCOL, NETWORKS, PROTOCOLS } from '@/lib/config';
import type { Protocol } from '@/lib/config';

// Cache transactions in localStorage
const CACHE_KEY = 'stablepay_transactions_v2';

const getCacheKey = (protocol: Protocol, addressesKey: string) => {
    const base = protocol === DEFAULT_PROTOCOL ? CACHE_KEY : `${CACHE_KEY}_${protocol}`;
    return `${base}_${addressesKey || 'dev'}`;
};

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
export type PageSize = (typeof PAGE_SIZE_OPTIONS)[number];

export const SORT_BY_OPTIONS = ['blockNumber', 'timestamp', 'amountSC', 'amountBC'] as const;
export type SortBy = (typeof SORT_BY_OPTIONS)[number];

export const SORT_DIRECTION_OPTIONS = ['desc', 'asc'] as const;
export type SortDirection = (typeof SORT_DIRECTION_OPTIONS)[number];

const SORT_BY_LABELS: Record<SortBy, string> = {
    blockNumber: 'Block Number',
    timestamp: 'Timestamp',
    amountSC: 'Amount SC',
    amountBC: 'Amount BC',
};
export { SORT_BY_LABELS };

export const getRiskLevel = (amount: string): "high" | "medium" | "low" => {
    const numAmount = parseFloat(amount);
    if (numAmount > 100) return "high";
    if (numAmount > 50) return "medium";
    return "low";
};

export interface TransactionFilters {
    buyer: string;
    receiver: string;
    status: string;
    blockMin: string;
    blockMax: string;
    blockchain: string;
    amountSCMin: string;
    amountSCMax: string;
    amountBCMin: string;
    amountBCMax: string;
    risk: string;
    timestampStart: string;
    timestampEnd: string;
}

export const initialFilters: TransactionFilters = {
    buyer: '',
    receiver: '',
    status: '',
    blockMin: '',
    blockMax: '',
    blockchain: '',
    amountSCMin: '',
    amountSCMax: '',
    amountBCMin: '',
    amountBCMax: '',
    risk: '',
    timestampStart: '',
    timestampEnd: ''
};

interface CachedData {
    transactions: (Omit<TransactionEvent, 'blockNumber' | 'timestamp'> & {
        blockNumber: string;
        timestamp?: string; // ISO string
    })[];
    timestamp: number; // cache creation time
    isAllTransactionsFetched?: boolean;
    networkCursors?: Record<string, string>;
    networkError?: string | null;
    refreshFailed?: boolean; // the rows are from an older scan because the last refresh failed
}

// Reads the cached scan for a key with rows restored to their runtime types, or null if there is none
const readCachedScan = (key: string) => {
    try {
        const cached = localStorage.getItem(key);
        if (!cached) return null;
        const cacheData: CachedData = JSON.parse(cached);
        if (!Array.isArray(cacheData.transactions)) return null;
        const transactions: TransactionEvent[] = cacheData.transactions.map(event => ({
            ...event,
            blockNumber: BigInt(event.blockNumber),
            timestamp: event.timestamp ? new Date(event.timestamp) : undefined,
        }));
        return { ...cacheData, transactions };
    } catch (err) {
        console.warn('Failed to parse cached transactions:', err);
        return null;
    }
};

export const sortTransactions = (txs: TransactionEvent[], sortBy: SortBy, sortDirection: SortDirection) => {
    const sorted = [...txs];
    const dir = sortDirection === 'asc' ? 1 : -1;

    sorted.sort((a, b) => {
        switch (sortBy) {
            case 'blockNumber': {
                if (a.blockNumber < b.blockNumber) return -1 * dir;
                if (a.blockNumber > b.blockNumber) return 1 * dir;
                return 0;
            }
            case 'timestamp': {
                const aTime = a.timestamp?.getTime() ?? 0;
                const bTime = b.timestamp?.getTime() ?? 0;
                return (aTime - bTime) * dir;
            }
            case 'amountSC': {
                const aSC = parseUnits(a.amountSC, 6);
                const bSC = parseUnits(b.amountSC, 6);
                if (aSC < bSC) return -1 * dir;
                if (aSC > bSC) return 1 * dir;
                return 0;
            }
            case 'amountBC': {
                const aBC = parseUnits(a.amountBC, 18);
                const bBC = parseUnits(b.amountBC, 18);
                if (aBC < bBC) return -1 * dir;
                if (aBC > bBC) return 1 * dir;
                return 0;
            }
            default:
                return 0;
        }
    });

    return sorted;
};

// Message naming the networks that could not be scanned, or null if all succeeded
export const getNetworkError = (protocol: Protocol, cursors: Record<string, NetworkCursorResult>): string | null => {
    const failed = PROTOCOLS[protocol].deployments
        .filter(d => cursors[d.key]?.error)
        .map(d => NETWORKS[d.networkKey].name);
    return failed.length > 0 ? `Could not load transactions from ${failed.join(', ')}. Please try again.` : null;
};

export function useTransactions() {
    const { consideredAddresses } = useWallet();
    const isDevelopment = process.env.NODE_ENV === 'development';
    const activeAddresses = isDevelopment ? [] : consideredAddresses;
    const addressesKey = activeAddresses.slice().sort().join(',');
    const latestAddressesRef = useRef<string>(addressesKey);
    const { protocol } = useProtocol();
    const cacheKey = getCacheKey(protocol, addressesKey);
    const latestCacheKeyRef = useRef<string>(cacheKey);
    const [transactions, setTransactions] = useState<TransactionEvent[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [hasFetched, setHasFetched] = useState(false);

    // Progressive fetch state
    const [isAllTransactionsFetched, setIsAllTransactionsFetched] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [networkCursors, setNetworkCursors] = useState<Record<string, string>>({});
    const [networkError, setNetworkError] = useState<string | null>(null);
    const abortControllerRef = useRef<AbortController | null>(null);
    // Bumped whenever a scan starts or is cancelled; a scan only commits results while it owns the latest id
    const requestIdRef = useRef(0);
    // Bumped when a scan commits or is cancelled, so an older timestamp fetch cannot mark newer rows as done
    const timestampGenRef = useRef(0);
    // Set while the rows come from the cache after a failed refresh; only a successful Refresh verifies them again
    const refreshFailedRef = useRef(false);
    const MAX_EVENTS = 1000;

    // Pagination state
    const [currentPage, setCurrentPage] = useState(1);
    const [pageSize, setPageSize] = useState<PageSize>(25);

    // Sorting state
    const [sortBy, setSortBy] = useState<SortBy>('blockNumber');
    const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
    const [fetchingTimestamps, setFetchingTimestamps] = useState(false);
    const [timestampsFetched, setTimestampsFetched] = useState(false);

    // Filtering state
    const [filters, setFilters] = useState<TransactionFilters>(initialFilters);

    const clearFilters = useCallback(() => {
        setFilters(initialFilters);
        setCurrentPage(1);
    }, []);

    const applyFilters = useCallback((newFilters: TransactionFilters) => {
        setFilters(newFilters);
        setCurrentPage(1);
    }, []);

    // Helper to persist current transactions to cache (including timestamps)
    const persistToCache = useCallback((events: TransactionEvent[], targetCacheKey: string, fullyLoaded: boolean, cursors: Record<string, string>, netError: string | null, refreshFailed = false) => {
        const serializableEvents: CachedData['transactions'] = events.map(event => ({
            ...event,
            blockNumber: event.blockNumber.toString(),
            timestamp: event.timestamp ? event.timestamp.toISOString() : undefined,
        }));
        const cacheData: CachedData = {
            transactions: serializableEvents,
            timestamp: Date.now(),
            isAllTransactionsFetched: fullyLoaded,
            networkCursors: cursors,
            networkError: netError,
            refreshFailed,
        };
        try {
            localStorage.setItem(targetCacheKey, JSON.stringify(cacheData));
        } catch (err) {
            console.warn('Failed to persist cache:', err);
        }
    }, []);

    // Add fetched timestamps to the cached scan without changing its events or scan state
    const persistTimestampsToCache = useCallback((timestamped: TransactionEvent[], targetCacheKey: string) => {
        try {
            const cached = localStorage.getItem(targetCacheKey);
            if (!cached) return;
            const cacheData: CachedData = JSON.parse(cached);
            if (!Array.isArray(cacheData.transactions)) return;
            const timestampMap = new Map<string, string>();
            timestamped.forEach(tx => {
                if (tx.timestamp) timestampMap.set(tx.transactionHash, tx.timestamp.toISOString());
            });
            cacheData.transactions = cacheData.transactions.map(tx => {
                const ts = timestampMap.get(tx.transactionHash);
                return !tx.timestamp && ts ? { ...tx, timestamp: ts } : tx;
            });
            localStorage.setItem(targetCacheKey, JSON.stringify(cacheData));
        } catch (err) {
            console.warn('Failed to persist cache:', err);
        }
    }, []);

    useEffect(() => {
        setFilters(initialFilters);
    }, [protocol]);

    // Clear state when wallet changes
    useEffect(() => {
        latestAddressesRef.current = addressesKey;
        latestCacheKeyRef.current = cacheKey;
        abortControllerRef.current?.abort();
        requestIdRef.current++;
        refreshFailedRef.current = false;
        // Reset state for new wallet context
        setTransactions([]);
        setHasFetched(false);
        setError(null);
        setLoading(false);
        setLoadingMore(false);
        setCurrentPage(1);
        timestampGenRef.current++;
        setTimestampsFetched(false);
        setIsAllTransactionsFetched(false);
        setNetworkCursors({});
        setNetworkError(null);
        if (!isDevelopment && activeAddresses.length === 0) return;

        const cachedScan = readCachedScan(cacheKey);
        if (cachedScan) {
            const restoredTransactions = cachedScan.transactions;
            setTransactions(restoredTransactions);
            setHasFetched(true);
            if (cachedScan.isAllTransactionsFetched !== undefined) setIsAllTransactionsFetched(cachedScan.isAllTransactionsFetched);
            if (cachedScan.networkCursors) setNetworkCursors(cachedScan.networkCursors);
            setNetworkError(cachedScan.networkError ?? null);
            refreshFailedRef.current = cachedScan.refreshFailed ?? false;

            // If cached data already has timestamps, mark as fetched
            const hasAllTimestamps = restoredTransactions.length > 0 && restoredTransactions.every(tx => tx.timestamp);
            if (hasAllTimestamps) setTimestampsFetched(true);
        }
    }, [addressesKey, cacheKey, isDevelopment]);

    // Filtered transactions
    const filteredTransactions = useMemo(() => {
        return transactions.filter(tx => {
            if (filters.buyer && !tx.buyer.toLowerCase().includes(filters.buyer.toLowerCase())) return false;
            if (filters.receiver && !tx.receiver.toLowerCase().includes(filters.receiver.toLowerCase())) return false;
            if (filters.status && filters.status !== 'completed' && filters.status !== 'all') return false; // Assuming all are completed in the mock data
            
            if (filters.blockMin) {
                if (!/^\d+$/.test(filters.blockMin)) return false;
                if (tx.blockNumber < BigInt(filters.blockMin)) return false;
            }
            if (filters.blockMax) {
                if (!/^\d+$/.test(filters.blockMax)) return false;
                if (tx.blockNumber > BigInt(filters.blockMax)) return false;
            }
            if (filters.blockchain && filters.blockchain !== 'all' && tx.networkName !== filters.blockchain) return false;
            
            if (filters.amountSCMin && parseFloat(tx.amountSC) < parseFloat(filters.amountSCMin)) return false;
            if (filters.amountSCMax && parseFloat(tx.amountSC) > parseFloat(filters.amountSCMax)) return false;
            
            if (filters.amountBCMin && parseFloat(tx.amountBC) < parseFloat(filters.amountBCMin)) return false;
            if (filters.amountBCMax && parseFloat(tx.amountBC) > parseFloat(filters.amountBCMax)) return false;
            
            if (filters.risk && filters.risk !== 'all' && getRiskLevel(tx.amountSC) !== filters.risk.toLowerCase()) return false;
            
            if (filters.timestampStart && (!tx.timestamp || tx.timestamp < new Date(filters.timestampStart))) return false;
            if (filters.timestampEnd) {
                if (!tx.timestamp) return false;
                const endDate = new Date(filters.timestampEnd);
                endDate.setHours(23, 59, 59, 999);
                if (tx.timestamp > endDate) return false;
            }
            
            return true;
        });
    }, [transactions, filters]);

    // Sorted transactions (operates on FILTERED transactions before pagination)
    const sortedTransactions = useMemo(() => {
        return sortTransactions(filteredTransactions, sortBy, sortDirection);
    }, [filteredTransactions, sortBy, sortDirection]);

    // Pagination computed values
    const totalPages = useMemo(() => {
        return Math.max(1, Math.ceil(sortedTransactions.length / pageSize));
    }, [sortedTransactions.length, pageSize]);

    // Clamp currentPage when totalPages changes (e.g. after changing pageSize)
    useEffect(() => {
        if (currentPage > totalPages) {
            setCurrentPage(totalPages);
        }
    }, [totalPages, currentPage]);

    const paginatedTransactions = useMemo(() => {
        const startIndex = (currentPage - 1) * pageSize;
        const endIndex = startIndex + pageSize;
        return sortedTransactions.slice(startIndex, endIndex);
    }, [sortedTransactions, currentPage, pageSize]);

    const goToPage = useCallback((page: number) => {
        const clamped = Math.max(1, Math.min(page, totalPages));
        setCurrentPage(clamped);
    }, [totalPages]);

    const changePageSize = useCallback((newSize: PageSize) => {
        setPageSize(newSize);
        setCurrentPage(1);
    }, []);

    // Fetch timestamps on demand (when user sorts by timestamp)
    const fetchTimestamps = useCallback(async () => {
        if (timestampsFetched || fetchingTimestamps || transactions.length === 0) return;

        const cacheKeyAtStart = cacheKey;
        const timestampGen = timestampGenRef.current;
        try {
            setFetchingTimestamps(true);
            const withTimestamps = await transactionService.fetchTimestampsForEvents(transactions);
            // Guard: if addresses or protocol changed during the async fetch, discard stale results
            if (latestCacheKeyRef.current !== cacheKeyAtStart) return;
            setTransactions(prev => {
                const timestampMap = new Map<string, Date>();
                withTimestamps.forEach(tx => {
                    if (tx.timestamp) timestampMap.set(tx.transactionHash, tx.timestamp);
                });
                
                const updatedTransactions = prev.map(tx => {
                    const ts = timestampMap.get(tx.transactionHash);
                    if (!tx.timestamp && ts) {
                        return { ...tx, timestamp: ts };
                    }
                    return tx;
                });
                
                return updatedTransactions;
            });
            // Update cache with timestamps using the addresses that were active at fetch start
            persistTimestampsToCache(withTimestamps, cacheKeyAtStart);
            if (timestampGenRef.current === timestampGen) setTimestampsFetched(true);
        } catch (err) {
            console.error('Error fetching timestamps:', err);
        } finally {
            setFetchingTimestamps(false);
        }
    }, [timestampsFetched, fetchingTimestamps, transactions, cacheKey, persistTimestampsToCache]);

    // When sort changes to timestamp, auto-fetch timestamps if not already done
    const changeSortBy = useCallback((newSortBy: SortBy) => {
        setSortBy(newSortBy);
        setCurrentPage(1);
    }, []);

    // Auto-fetch timestamps when sortBy is 'timestamp' or timestamp filters are applied and they haven't been fetched
    const needsTimestamps = sortBy === 'timestamp' || !!filters.timestampStart || !!filters.timestampEnd;
    
    useEffect(() => {
        if (needsTimestamps && !timestampsFetched && !fetchingTimestamps && transactions.length > 0) {
            fetchTimestamps();
        }
    }, [needsTimestamps, timestampsFetched, fetchingTimestamps, transactions.length, fetchTimestamps]);

    // Fetch timestamps specifically for a subset of transactions (e.g., during export)
    const fetchTimestampsForExport = useCallback(async (txsToFetch: TransactionEvent[]) => {
        const cacheKeyAtStart = latestCacheKeyRef.current;
        const withTimestamps = await transactionService.fetchTimestampsForEvents(txsToFetch);
        if (latestCacheKeyRef.current !== cacheKeyAtStart) return withTimestamps;
        
        // Update local state and cache with newly fetched timestamps
        setTransactions(prev => {
            const timestampMap = new Map<string, Date>();
            withTimestamps.forEach(tx => {
                if (tx.timestamp) timestampMap.set(tx.transactionHash, tx.timestamp);
            });
            
            const updatedTransactions = prev.map(tx => {
                const ts = timestampMap.get(tx.transactionHash);
                if (!tx.timestamp && ts) {
                    return { ...tx, timestamp: ts };
                }
                return tx;
            });
            
            return updatedTransactions;
        });
        persistTimestampsToCache(withTimestamps, cacheKeyAtStart);

        return withTimestamps;
    }, [persistTimestampsToCache]);

    const changeSortDirection = useCallback((newDir: SortDirection) => {
        setSortDirection(newDir);
        setCurrentPage(1);
    }, []);

    const fetchTransactions = async () => {
        const requestAddresses = latestAddressesRef.current;
        const requestCacheKey = latestCacheKeyRef.current;
        const requestProtocol = protocol;
        const requestId = ++requestIdRef.current;
        const isCurrentRequest = () => requestIdRef.current === requestId && latestCacheKeyRef.current === requestCacheKey;
        try {
            setLoading(true);
            setLoadingMore(false);
            setError(null);
            setIsAllTransactionsFetched(false);
            setNetworkCursors({});
            setNetworkError(null);
            if (!isDevelopment && !requestAddresses) throw new Error('Connect a wallet or add a merchant address to fetch transactions');

            if (abortControllerRef.current) {
                abortControllerRef.current.abort();
            }
            const abortController = new AbortController();
            abortControllerRef.current = abortController;

            let currentEvents: TransactionEvent[] = [];
            let hitLimit = false;

            const cursors = await transactionService.fetchStableCoinPurchasesProgressive(
                requestProtocol,
                requestAddresses ? requestAddresses.split(',') : undefined,
                (chunk) => {
                    if (!isCurrentRequest()) return;
                    currentEvents = [...currentEvents, ...chunk];
                    if (currentEvents.length >= MAX_EVENTS) {
                        currentEvents = currentEvents.slice(0, MAX_EVENTS);
                        hitLimit = true;
                        abortController.abort();
                    }
                    setTransactions(currentEvents);
                    setHasFetched(true);
                    setCurrentPage(1);
                },
                { signal: abortController.signal }
            );

            if (!isCurrentRequest()) return;

            const fetchError = getNetworkError(requestProtocol, cursors);
            // A failed refresh that found nothing shows the last committed scan from the cache instead, and saves only the warning with it
            const lastScan = fetchError && currentEvents.length === 0 ? readCachedScan(requestCacheKey) : null;
            if (lastScan && lastScan.transactions.length > 0) {
                setTransactions(lastScan.transactions);
                setHasFetched(true);
                setNetworkCursors(lastScan.networkCursors ?? {});
                setIsAllTransactionsFetched(lastScan.isAllTransactionsFetched ?? false);
                setNetworkError(fetchError);
                timestampGenRef.current++;
                setTimestampsFetched(lastScan.transactions.every(tx => tx.timestamp));
                refreshFailedRef.current = true;
                persistToCache(lastScan.transactions, requestCacheKey, lastScan.isAllTransactionsFetched ?? false, lastScan.networkCursors ?? {}, fetchError, true);
                return;
            }

            // Otherwise the refresh result replaces the old rows, even when no chunk arrived
            refreshFailedRef.current = false;
            setTransactions(currentEvents);
            setHasFetched(true);
            const newCursors: Record<string, string> = {};
            for (const [key, res] of Object.entries(cursors)) {
                newCursors[key] = res.cursor;
            }
            setNetworkCursors(newCursors);
            setNetworkError(fetchError);
            const allScanned = Object.values(cursors).every(c => c.cursor === '0');
            setIsAllTransactionsFetched(allScanned);

            timestampGenRef.current++;
            setTimestampsFetched(false);
            persistToCache(currentEvents, requestCacheKey, allScanned, newCursors, fetchError);
        } catch (err) {
            console.error('Error fetching transactions:', err);
            if (isCurrentRequest()) setError(err instanceof Error ? err.message : 'Failed to fetch transactions');
        } finally {
            if (requestIdRef.current === requestId) setLoading(false);
        }
    };

    const fetchMore = async () => {
        if (isAllTransactionsFetched || loadingMore || Object.keys(networkCursors).length === 0) return;
        const requestAddresses = latestAddressesRef.current;
        const requestCacheKey = latestCacheKeyRef.current;
        const requestProtocol = protocol;
        const requestId = ++requestIdRef.current;
        const isCurrentRequest = () => requestIdRef.current === requestId && latestCacheKeyRef.current === requestCacheKey;
        try {
            setLoadingMore(true);
            setLoading(false);
            setError(null);

            if (abortControllerRef.current) {
                abortControllerRef.current.abort();
            }
            const abortController = new AbortController();
            abortControllerRef.current = abortController;

            let newEvents: TransactionEvent[] = [];
            let hitLimit = false;
            const currentTotal = transactions.length;

            const cursors = await transactionService.fetchStableCoinPurchasesProgressive(
                requestProtocol,
                requestAddresses ? requestAddresses.split(',') : undefined,
                (chunk) => {
                    if (!isCurrentRequest()) return;
                    newEvents = [...newEvents, ...chunk];
                    if (newEvents.length >= MAX_EVENTS) {
                        newEvents = newEvents.slice(0, MAX_EVENTS);
                        hitLimit = true;
                        abortController.abort();
                    }
                    setTransactions(prev => [...prev.slice(0, currentTotal), ...newEvents]);
                },
                { signal: abortController.signal, cursors: networkCursors }
            );

            if (!isCurrentRequest()) return;

            const newCursors: Record<string, string> = {};
            for (const [key, res] of Object.entries(cursors)) {
                newCursors[key] = res.cursor;
            }
            setNetworkCursors(newCursors);
            const fetchError = getNetworkError(requestProtocol, cursors);
            // Finishing the restored scan does not verify the failed refresh, so its warning stays
            const shownError = fetchError ?? (refreshFailedRef.current ? networkError : null);
            setNetworkError(shownError);
            const allScanned = Object.values(cursors).every(c => c.cursor === '0');
            setIsAllTransactionsFetched(allScanned);

            timestampGenRef.current++;
            setTimestampsFetched(false);

            setTransactions(prev => {
                if (requestIdRef.current === requestId) persistToCache(prev, requestCacheKey, allScanned, newCursors, shownError, refreshFailedRef.current);
                return prev;
            });

        } catch (err) {
            console.error('Error fetching more transactions:', err);
            if (isCurrentRequest()) setError(err instanceof Error ? err.message : 'Failed to fetch more transactions');
        } finally {
            if (requestIdRef.current === requestId) setLoadingMore(false);
        }
    };

    const clearCache = () => {
        abortControllerRef.current?.abort();
        requestIdRef.current++;
        refreshFailedRef.current = false;
        setLoading(false);
        setLoadingMore(false);
        localStorage.removeItem(cacheKey);
        setTransactions([]);
        setHasFetched(false);
        setIsAllTransactionsFetched(false);
        setNetworkCursors({});
        setNetworkError(null);
        setCurrentPage(1);
        timestampGenRef.current++;
        setTimestampsFetched(false);
    };

    return {
        protocol,
        transactions,
        paginatedTransactions,
        loading,
        error,
        networkError,
        hasFetched,
        isAllTransactionsFetched,
        loadingMore,
        fetchTransactions,
        fetchMore,
        clearCache,
        fetchTimestampsForExport,
        // Pagination
        currentPage,
        pageSize,
        totalPages,
        filteredTransactions,
        totalCount: filteredTransactions.length,
        goToPage,
        changePageSize,
        pageSizeOptions: PAGE_SIZE_OPTIONS,
        // Filtering
        filters,
        applyFilters,
        clearFilters,
        // Sorting
        sortBy,
        sortDirection,
        changeSortBy,
        changeSortDirection,
        fetchingTimestamps,
        timestampsFetched,
        sortByOptions: SORT_BY_OPTIONS,
        sortByLabels: SORT_BY_LABELS,
        sortDirectionOptions: SORT_DIRECTION_OPTIONS,
    };
}
