import { cacheXStoreApiResponse, getCachedXStoreApiResponse, queueXStoreOfflineOperation, updateCachedXStoreApiResponses } from "@workspace/api-client-react";
const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export type PoultryCustomerRecord = {
  id: string;
  name: string;
  phone: string;
  shopName: string | null;
  shopAddress: string | null;
  createdAt?: string;
  updatedAt?: string;
};
export type PoultryCustomer = PoultryCustomerRecord & {
  balance: number;
  totalSales: number;
  totalPaid: number;
};
export type PoultryStatementRow = {
  id: string;
  type: 'invoice' | 'payment' | 'manual_debt';
  invoiceNo: string | null;
  date: string;
  actorName: string;
  total: number;
  paid: number;
  note: string | null;
  items: Array<{ productName: string; quantityKg: number; unitPrice: number; total: number; deadWeightKg: number; deadTotal: number }>;
};
export type PoultryStatement = {
  customer: PoultryCustomerRecord;
  from: string | null;
  to: string | null;
  openingBalance: number;
  summary: { totalKg: number; sales: number; paid: number; remaining: number };
  rows: PoultryStatementRow[];
};
export type PoultryInvoiceResult = {
  id: string;
  invoiceNo: string;
  total: number;
  deadWeightKg: number;
  deadTotal: number;
  amountPaid: number;
  extraCollection: number;
  amountReceived: number;
  balance: number;
  createdAt: string;
  cashierName: string;
};
export type PoultryPaymentResult = {
  id: string;
  amount: number;
  createdAt: string;
  collectorName: string;
};
export type PoultryInvoiceListItem = {
  id: string;
  invoiceNo: string;
  date: string;
  customerId: string;
  customerName: string;
  shopName: string | null;
  phone: string;
  cashierName: string;
  total: number;
  amountPaid: number;
  balance: number;
  amountReceived: number;
  extraCollection: number;
  items: Array<{ productName: string; quantityKg: number; unitPrice: number; total: number; deadWeightKg: number; deadTotal: number }>;
};
export type PoultryInvoiceListResponse = {
  invoices: PoultryInvoiceListItem[];
  summary: { count: number; sales: number; paid: number; outstanding: number; totalKg: number };
};

export type PoultryFinancialReport = {
  from: string; to: string; invoiceCount: number; totalSales: number; totalCollected: number;
  outstanding: number; totalKg: number; customerCount: number; averageInvoice: number;
  costOfGoodsSold: number; grossProfit: number;
};
export type PoultryFarmSummary={stock:Array<{productName:string;quantityKg:number;costValue:number;pendingOfflineKg?:number}>;movements:Array<{id:string;type:'in'|'out';productName:string;quantityKg:number;unitCost:number;totalCost:number;note:string|null;invoiceId:string|null;createdAt:string}>;summary:{currentKg:number;currentCostValue:number;periodInKg:number;periodOutKg:number;periodInCost:number;periodOutCost:number;pendingOfflineKg?:number}};
export type PoultryNotification = {
  id: string;
  type: 'invoice' | 'payment';
  title: string;
  detail: string;
  createdAt: string;
  href: string;
};
export type PoultryCustomerInput = { name: string; phone?: string; shopName?: string; shopAddress?: string };
export type PoultryInvoiceInput = { items: Array<{ productName: string; quantityKg: number; unitPrice: number; deadWeightKg?: number }>; amountPaid: number };

async function poultryRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const url = '/api/xstore/poultry' + path;
  const method = (init?.method || 'GET').toUpperCase();
  const offlineCapableWrite =
    method === 'POST' &&
      (url === '/api/xstore/poultry/customers' || url === '/api/xstore/poultry/farm/entries' || /^\/api\/xstore\/poultry\/customers\/[0-9a-f-]+\/(?:invoices|payments|manual-debt)$/i.test(url)) ||
    method === 'PATCH' && /^\/api\/xstore\/poultry\/customers\/[0-9a-f-]+$/i.test(url);
  if (
    offlineCapableWrite &&
    !headers.has('Idempotency-Key') &&
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) headers.set('Idempotency-Key', crypto.randomUUID());
  const idempotencyKey = headers.get('Idempotency-Key');
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: 'include',
      cache: 'no-store',
      headers,
    });
  } catch (error) {
    if (idempotencyKey && error && typeof error === 'object') Object.assign(error, { idempotencyKey });
    if (!init?.method || init.method.toUpperCase() === 'GET') {
      const cached = await getCachedXStoreApiResponse<T>(url);
      if (cached !== null) {
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('xstore:offline-fallback'));
        return cached;
      }
    }
    throw error;
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if ((!init?.method || init.method.toUpperCase() === 'GET') && response.status >= 500) {
      const cached = await getCachedXStoreApiResponse<T>(url);
      if (cached !== null) {
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('xstore:offline-fallback'));
        return cached;
      }
    }
    const message = payload && typeof payload.error === 'string' ? payload.error : 'تعذر تنفيذ العملية.';
    const requestError = new Error(message) as Error & { status?: number; idempotencyKey?: string };
    requestError.status = response.status;
    if (idempotencyKey) requestError.idempotencyKey = idempotencyKey;
    throw requestError;
  }
  if (!init?.method || init.method.toUpperCase() === 'GET') {
    await cacheXStoreApiResponse(url, payload);
  }
  return payload as T;
}

function shouldQueuePoultryWrite(error: unknown): boolean {
  const status = error && typeof error === 'object' && 'status' in error
    ? Number((error as { status?: unknown }).status)
    : 0;
  return (typeof navigator !== 'undefined' && !navigator.onLine) || error instanceof TypeError || status >= 500;
}

function requestOperationId(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('idempotencyKey' in error)) return undefined;
  const value = (error as { idempotencyKey?: unknown }).idempotencyKey;
  return typeof value === 'string' && value ? value : undefined;
}

async function queuePoultryInvoice(customerId: string, input: PoultryInvoiceInput, operationId?: string, requestedInvoiceNo?: string): Promise<PoultryInvoiceResult> {
  const path = '/customers/' + encodeURIComponent(customerId) + '/invoices';
  const id = operationId || (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '');
  if (!id) throw new Error('هذا المتصفح لا يدعم إنشاء معرّفات آمنة للعمليات.');
  const invoiceNo = requestedInvoiceNo || 'PD-OFF-' + id.replaceAll('-', '').slice(0, 24).toUpperCase();
  const queuedInput = { ...input, invoiceNo };
  await queueXStoreOfflineOperation('/api/xstore/poultry' + path, queuedInput, id);
  const session = await getCachedXStoreApiResponse<{ name?: string }>('/api/xstore/session');
  const total = roundMoney(input.items.reduce((sum, item) => sum + Math.max(0, roundMoney(item.quantityKg * item.unitPrice) - roundMoney((item.deadWeightKg || 0) * item.unitPrice)), 0));
  const amountReceived = Math.max(0, roundMoney(input.amountPaid));
  const amountPaid = Math.min(total, amountReceived);
  const extraCollection = roundMoney(Math.max(0, amountReceived - total));
  const result: PoultryInvoiceResult = {
    id,
    invoiceNo,
    total,
    deadWeightKg: roundMoney(input.items.reduce((sum, item) => sum + (item.deadWeightKg || 0), 0)),
    deadTotal: roundMoney(input.items.reduce((sum, item) => sum + roundMoney((item.deadWeightKg || 0) * item.unitPrice), 0)),
    amountPaid,
    extraCollection,
    amountReceived,
    balance: roundMoney(total - amountPaid),
    createdAt: new Date().toISOString(),
    cashierName: session?.name || '—',
  };
  const delta = roundMoney(total - amountReceived);
  await updateCachedXStoreApiResponses('/api/xstore/poultry/customers?', value =>
    Array.isArray(value) ? (value as PoultryCustomer[]).map(customer => customer.id === customerId
      ? { ...customer, balance: roundMoney(customer.balance + delta), totalSales: roundMoney(customer.totalSales + total), totalPaid: roundMoney(customer.totalPaid + amountReceived) }
      : customer) : value,
  );
  await updateCachedXStoreApiResponses('/api/xstore/poultry/customers/' + encodeURIComponent(customerId) + '/statement?', value => {
    if (!value || typeof value !== 'object' || !('summary' in value) || !('rows' in value)) return value;
    const statement = value as PoultryStatement;
    const invoiceRow: PoultryStatementRow = {
      id, type: 'invoice', invoiceNo: result.invoiceNo, date: result.createdAt, actorName: result.cashierName,
      total, paid: amountPaid, note: null,
      items: input.items.map(item => {
        const deadWeightKg = item.deadWeightKg || 0;
        const deadTotal = roundMoney(deadWeightKg * item.unitPrice);
        return { productName: item.productName, quantityKg: item.quantityKg, unitPrice: item.unitPrice, total: roundMoney(Math.max(0, item.quantityKg * item.unitPrice - deadTotal)), deadWeightKg, deadTotal };
      }),
    };
    const paymentRow: PoultryStatementRow | null = extraCollection > 0 ? {
      id: id + ':collection', type: 'payment', invoiceNo: null, date: result.createdAt, actorName: result.cashierName,
      total: 0, paid: extraCollection, note: 'تحصيل من الرصيد السابق مع الفاتورة ' + result.invoiceNo, items: [],
    } : null;
    return {
      ...statement,
      summary: { ...statement.summary, totalKg: roundMoney(statement.summary.totalKg + input.items.reduce((sum, item) => sum + item.quantityKg, 0)), sales: roundMoney(statement.summary.sales + total), paid: roundMoney(statement.summary.paid + amountReceived), remaining: roundMoney(statement.summary.remaining + delta) },
      rows: [...(paymentRow ? [paymentRow] : []), invoiceRow, ...statement.rows],
    };
  });
  await updateCachedXStoreApiResponses('/api/xstore/poultry/farm/summary', value => {
    if (!value || typeof value !== 'object' || !('stock' in value) || !('summary' in value)) return value;
    const farm = value as PoultryFarmSummary;
    const totalPendingKg = roundMoney(input.items.reduce((sum, item) => sum + item.quantityKg, 0));
    const stock = farm.stock.map(row => {
      const pendingForProduct = input.items
        .filter(item => item.productName.trim().toLocaleLowerCase() === row.productName.toLocaleLowerCase())
        .reduce((sum, item) => sum + item.quantityKg, 0);
      return pendingForProduct > 0
        ? { ...row, pendingOfflineKg: roundMoney((row.pendingOfflineKg || 0) + pendingForProduct) }
        : row;
    });
    return {
      ...farm,
      stock,
      summary: { ...farm.summary, pendingOfflineKg: roundMoney((farm.summary.pendingOfflineKg || 0) + totalPendingKg) },
    };
  });
  return result;
}

async function queuePoultryFarmEntry(input: { productName: string; quantityKg: number; unitCost: number; note?: string }, operationId?: string) {
  const id = operationId || (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '');
  if (!id) throw new Error('هذا المتصفح لا يدعم إنشاء معرّفات آمنة للعمليات.');
  const productName = input.productName.trim();
  const quantityKg = roundMoney(input.quantityKg);
  const unitCost = roundMoney(input.unitCost);
  const note = input.note?.trim() || null;
  const createdAt = new Date().toISOString();
  const result = { id, productName, quantityKg, unitCost, note, createdAt };
  await queueXStoreOfflineOperation('/api/xstore/poultry/farm/entries', { ...input, productName, quantityKg, unitCost, note }, id);
  const totalCost = roundMoney(quantityKg * unitCost);
  await updateCachedXStoreApiResponses('/api/xstore/poultry/farm/summary', (value, url = '') => {
    if (!value || typeof value !== 'object' || !('stock' in value) || !('summary' in value) || !('movements' in value)) return value;
    const farm = value as PoultryFarmSummary;
    const existing = farm.stock.find(row => row.productName.toLocaleLowerCase() === productName.toLocaleLowerCase());
    const stock = existing
      ? farm.stock.map(row => row.productName === existing.productName ? { ...row, quantityKg: roundMoney(row.quantityKg + quantityKg), costValue: roundMoney(row.costValue + totalCost) } : row)
      : [...farm.stock, { productName, quantityKg, costValue: totalCost }];
    const params = new URL(url, 'https://x-store.local').searchParams;
    const from = params.get('from') || '';
    const to = params.get('to') || '';
    const entryDate = createdAt.slice(0, 10);
    const inPeriod = (!from || entryDate >= from) && (!to || entryDate <= to);
    return {
      ...farm,
      stock,
      summary: {
        ...farm.summary,
        currentKg: roundMoney(farm.summary.currentKg + quantityKg),
        currentCostValue: roundMoney(farm.summary.currentCostValue + totalCost),
        periodInKg: inPeriod ? roundMoney(farm.summary.periodInKg + quantityKg) : farm.summary.periodInKg,
        periodInCost: inPeriod ? roundMoney(farm.summary.periodInCost + totalCost) : farm.summary.periodInCost,
      },
      movements: inPeriod ? [{ id, type: 'in' as const, productName, quantityKg, unitCost, totalCost, note, invoiceId: null, createdAt }, ...farm.movements] : farm.movements,
    };
  });
  return result;
}

async function queuePoultryCustomer(input: PoultryCustomerInput, operationId?: string): Promise<PoultryCustomerRecord> {
  const id = operationId || (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '');
  if (!id) throw new Error('هذا المتصفح لا يدعم إنشاء معرّفات آمنة للعمليات.');
  const now = new Date().toISOString();
  const customer: PoultryCustomer = {
    id,
    name: input.name.trim(),
    phone: input.phone?.trim() || '',
    shopName: input.shopName?.trim() || null,
    shopAddress: input.shopAddress?.trim() || null,
    createdAt: now,
    updatedAt: now,
    balance: 0,
    totalSales: 0,
    totalPaid: 0,
  };
  await queueXStoreOfflineOperation('/api/xstore/poultry/customers', input, id);
  const cachedCustomers = await getCachedXStoreApiResponse<PoultryCustomer[]>('/api/xstore/poultry/customers?search=');
  if (!cachedCustomers) await cacheXStoreApiResponse('/api/xstore/poultry/customers?search=', [customer]);
  await updateCachedXStoreApiResponses('/api/xstore/poultry/customers?', value =>
    Array.isArray(value) && !(value as PoultryCustomer[]).some(row => row.id === id)
      ? [customer, ...(value as PoultryCustomer[])]
      : value,
  );
  return customer;
}

async function queuePoultryCustomerUpdate(customerId: string, input: PoultryCustomerInput, operationId?: string): Promise<PoultryCustomerRecord> {
  const id = operationId || (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '');
  if (!id) throw new Error('هذا المتصفح لا يدعم إنشاء معرّفات آمنة للعمليات.');
  const customer: PoultryCustomerRecord = {
    id: customerId,
    name: input.name.trim(),
    phone: input.phone?.trim() || '',
    shopName: input.shopName?.trim() || null,
    shopAddress: input.shopAddress?.trim() || null,
    updatedAt: new Date().toISOString(),
  };
  await queueXStoreOfflineOperation('/api/xstore/poultry/customers/' + encodeURIComponent(customerId), input, id, 'PATCH');
  await updateCachedXStoreApiResponses('/api/xstore/poultry/customers?', value =>
    Array.isArray(value) ? (value as PoultryCustomer[]).map(row => row.id === customerId ? { ...row, ...customer } : row) : value,
  );
  await updateCachedXStoreApiResponses('/api/xstore/poultry/customers/' + encodeURIComponent(customerId) + '/statement?', value => {
    if (!value || typeof value !== 'object' || !('customer' in value)) return value;
    return { ...value, customer: { ...(value as PoultryStatement).customer, ...customer } };
  });
  return customer;
}

async function queuePoultryPayment(customerId: string, amount: number, note?: string, operationId?: string): Promise<PoultryPaymentResult> {
  const action = note === undefined ? 'payments' : 'manual-debt';
  const path = '/customers/' + encodeURIComponent(customerId) + '/' + action;
  const body = note === undefined ? { amount } : { amount, note };
  const id = await queueXStoreOfflineOperation('/api/xstore/poultry' + path, body, operationId);
  const session = await getCachedXStoreApiResponse<{ name?: string }>('/api/xstore/session');
  const result: PoultryPaymentResult = { id, amount: roundMoney(amount), createdAt: new Date().toISOString(), collectorName: session?.name || '—' };
  const isDebt = note !== undefined;
  await updateCachedXStoreApiResponses('/api/xstore/poultry/customers?', value =>
    Array.isArray(value) ? (value as PoultryCustomer[]).map(customer => customer.id === customerId
      ? { ...customer, balance: roundMoney(customer.balance + (isDebt ? amount : -amount)), totalPaid: roundMoney(customer.totalPaid + (isDebt ? 0 : amount)) }
      : customer) : value,
  );
  await updateCachedXStoreApiResponses('/api/xstore/poultry/customers/' + encodeURIComponent(customerId) + '/statement?', value => {
    if (!value || typeof value !== 'object' || !('summary' in value) || !('rows' in value)) return value;
    const statement = value as PoultryStatement;
    const row: PoultryStatementRow = {
      id, type: isDebt ? 'manual_debt' : 'payment', invoiceNo: null, date: result.createdAt,
      actorName: result.collectorName, total: isDebt ? amount : 0, paid: isDebt ? 0 : amount,
      note: isDebt ? 'مديونية يدوية: ' + note : null, items: [],
    };
    return {
      ...statement,
      summary: { ...statement.summary, paid: roundMoney(statement.summary.paid + (isDebt ? 0 : amount)), remaining: roundMoney(statement.summary.remaining + (isDebt ? amount : -amount)) },
      rows: [row, ...statement.rows],
    };
  });
  return result;
}

export const poultryApi = {
  async listCustomers(search = '') {
    const path = '/customers?search=' + encodeURIComponent(search);
    try {
      return await poultryRequest<PoultryCustomer[]>(path);
    } catch (error) {
      if (search.trim()) {
        const cachedAll = await getCachedXStoreApiResponse<PoultryCustomer[]>('/api/xstore/poultry/customers?search=');
        if (cachedAll) {
          const term = search.trim().toLocaleLowerCase();
          return cachedAll.filter(customer =>
            [customer.name, customer.phone, customer.shopName || ''].some(value => value.toLocaleLowerCase().includes(term)),
          );
        }
      }
      throw error;
    }
  },
  async createCustomer(input: PoultryCustomerInput) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return queuePoultryCustomer(input);
    try {
      return await poultryRequest<PoultryCustomerRecord>('/customers', { method: 'POST', body: JSON.stringify(input) });
    } catch (error) {
      if (shouldQueuePoultryWrite(error)) return queuePoultryCustomer(input, requestOperationId(error));
      throw error;
    }
  },
  async updateCustomer(customerId: string, input: PoultryCustomerInput) {
    const path = '/customers/' + encodeURIComponent(customerId);
    if (typeof navigator !== 'undefined' && !navigator.onLine) return queuePoultryCustomerUpdate(customerId, input);
    const operationId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : undefined;
    try {
      return await poultryRequest<PoultryCustomerRecord>(path, {
        method: 'PATCH',
        ...(operationId ? { headers: { 'Idempotency-Key': operationId } } : {}),
        body: JSON.stringify(input),
      });
    } catch (error) {
      if (shouldQueuePoultryWrite(error)) return queuePoultryCustomerUpdate(customerId, input, requestOperationId(error) || operationId);
      throw error;
    }
  },
  async getStatement(customerId: string, from: string, to: string) {
    try {
      return await poultryRequest<PoultryStatement>('/customers/' + encodeURIComponent(customerId) + '/statement?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to));
    } catch (error) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const customers = await poultryApi.listCustomers();
        const customer = customers.find(row => row.id === customerId);
        if (customer && customer.totalSales === 0 && customer.totalPaid === 0 && customer.balance === 0) {
          const emptyStatement: PoultryStatement = { customer, from, to, openingBalance: 0, summary: { totalKg: 0, sales: 0, paid: 0, remaining: 0 }, rows: [] };
          const statementUrl = '/api/xstore/poultry/customers/' + encodeURIComponent(customerId) + '/statement?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
          await cacheXStoreApiResponse(statementUrl, emptyStatement);
          return emptyStatement;
        }
      }
      throw error;
    }
  },
  async createInvoice(customerId: string, input: PoultryInvoiceInput) {
    const path = '/customers/' + encodeURIComponent(customerId) + '/invoices';
    if (typeof navigator !== 'undefined' && !navigator.onLine) return queuePoultryInvoice(customerId, input);
    const operationId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : undefined;
    const invoiceNo = operationId
      ? 'PD-' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '-' + operationId.slice(0, 5).toUpperCase()
      : undefined;
    const requestInput = invoiceNo ? { ...input, invoiceNo } : input;
    try {
      return await poultryRequest<PoultryInvoiceResult>(path, {
        method: 'POST',
        ...(operationId ? { headers: { 'Idempotency-Key': operationId } } : {}),
        body: JSON.stringify(requestInput),
      });
    } catch (error) {
      if (shouldQueuePoultryWrite(error)) return queuePoultryInvoice(customerId, input, requestOperationId(error) || operationId, invoiceNo);
      throw error;
    }
  },
  async collectPayment(customerId: string, amount: number) {
    const path = '/customers/' + encodeURIComponent(customerId) + '/payments';
    if (typeof navigator !== 'undefined' && !navigator.onLine) return queuePoultryPayment(customerId, amount);
    try {
      return await poultryRequest<PoultryPaymentResult>(path, { method: 'POST', body: JSON.stringify({ amount }) });
    } catch (error) {
      if (shouldQueuePoultryWrite(error)) return queuePoultryPayment(customerId, amount, undefined, requestOperationId(error));
      throw error;
    }
  },
  async addManualDebt(customerId: string, amount: number, note: string) {
    const path = '/customers/' + encodeURIComponent(customerId) + '/manual-debt';
    if (typeof navigator !== 'undefined' && !navigator.onLine) return queuePoultryPayment(customerId, amount, note);
    try {
      return await poultryRequest<PoultryPaymentResult>(path, { method: 'POST', body: JSON.stringify({ amount, note }) });
    } catch (error) {
      if (shouldQueuePoultryWrite(error)) return queuePoultryPayment(customerId, amount, note, requestOperationId(error));
      throw error;
    }
  },
  listInvoices(from = '', to = '', search = '') {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (search) params.set('search', search);
    const query = params.toString();
    return poultryRequest<PoultryInvoiceListResponse>('/invoices' + (query ? '?' + query : ''));
  },
  financialReport(from: string, to: string) { return poultryRequest<PoultryFinancialReport>('/reports/financial?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to)); },
  farmSummary(from='',to=''){const params=new URLSearchParams();if(from)params.set('from',from);if(to)params.set('to',to);return poultryRequest<PoultryFarmSummary>('/farm/summary'+(params.toString()?'?'+params.toString():''));},
  async addFarmEntry(input:{productName:string;quantityKg:number;unitCost:number;note?:string}){
    if (typeof navigator !== 'undefined' && !navigator.onLine) return queuePoultryFarmEntry(input);
    try {
      return await poultryRequest<{id:string;productName:string;quantityKg:number;unitCost:number;note:string|null;createdAt:string}>('/farm/entries',{method:'POST',body:JSON.stringify(input)});
    } catch (error) {
      if (shouldQueuePoultryWrite(error)) return queuePoultryFarmEntry(input, requestOperationId(error));
      throw error;
    }
  },
  notifications() {
    return poultryRequest<PoultryNotification[]>('/notifications');
  },
};
