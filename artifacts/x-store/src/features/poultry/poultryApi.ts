import { getCachedXStoreApiResponse, queueXStoreOfflineOperation } from "@workspace/api-client-react";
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
export type PoultryFarmSummary={stock:Array<{productName:string;quantityKg:number;costValue:number}>;movements:Array<{id:string;type:'in'|'out';productName:string;quantityKg:number;unitCost:number;totalCost:number;note:string|null;invoiceId:string|null;createdAt:string}>;summary:{currentKg:number;currentCostValue:number;periodInKg:number;periodOutKg:number;periodInCost:number;periodOutCost:number}};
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
  if (
    method === 'POST' &&
    /^\/api\/xstore\/poultry\/customers\/[0-9a-f-]+\/(?:invoices|payments|manual-debt)$/i.test(url) &&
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
      if (cached !== null) return cached;
    }
    throw error;
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if ((!init?.method || init.method.toUpperCase() === 'GET') && response.status >= 500) {
      const cached = await getCachedXStoreApiResponse<T>(url);
      if (cached !== null) return cached;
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

export const poultryApi = {
  listCustomers(search = '') {
    return poultryRequest<PoultryCustomer[]>('/customers?search=' + encodeURIComponent(search));
  },
  createCustomer(input: PoultryCustomerInput) {
    return poultryRequest<PoultryCustomerRecord>('/customers', { method: 'POST', body: JSON.stringify(input) });
  },
  updateCustomer(customerId: string, input: PoultryCustomerInput) {
    return poultryRequest<PoultryCustomerRecord>('/customers/' + encodeURIComponent(customerId), { method: 'PATCH', body: JSON.stringify(input) });
  },
  getStatement(customerId: string, from: string, to: string) {
    return poultryRequest<PoultryStatement>('/customers/' + encodeURIComponent(customerId) + '/statement?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to));
  },
  async createInvoice(customerId: string, input: PoultryInvoiceInput) {
    const path = '/customers/' + encodeURIComponent(customerId) + '/invoices';
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const operationId = await queueXStoreOfflineOperation('/api/xstore/poultry' + path, input);
      const session = await getCachedXStoreApiResponse<{ name?: string }>('/api/xstore/session');
      const total = roundMoney(input.items.reduce((sum, item) => sum + Math.max(0, roundMoney(item.quantityKg * item.unitPrice) - roundMoney((item.deadWeightKg || 0) * item.unitPrice)), 0));
      const amountReceived = Math.max(0, roundMoney(input.amountPaid));
      const amountPaid = Math.min(total, amountReceived);
      const extraCollection = roundMoney(Math.max(0, amountReceived - total));
      return {
        id: operationId,
        invoiceNo: 'PD-OFF-' + operationId.replaceAll('-', '').slice(0, 24).toUpperCase(),
        total,
        deadWeightKg: roundMoney(input.items.reduce((sum, item) => sum + (item.deadWeightKg || 0), 0)),
        deadTotal: roundMoney(input.items.reduce((sum, item) => sum + roundMoney((item.deadWeightKg || 0) * item.unitPrice), 0)),
        amountPaid,
        extraCollection,
        amountReceived,
        balance: roundMoney(total - amountPaid),
        createdAt: new Date().toISOString(),
        cashierName: session?.name || '—',
      } satisfies PoultryInvoiceResult;
    }
    return poultryRequest<PoultryInvoiceResult>(path, { method: 'POST', body: JSON.stringify(input) });
  },
  async collectPayment(customerId: string, amount: number) {
    const path = '/customers/' + encodeURIComponent(customerId) + '/payments';
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const operationId = await queueXStoreOfflineOperation('/api/xstore/poultry' + path, { amount });
      const session = await getCachedXStoreApiResponse<{ name?: string }>('/api/xstore/session');
      return { id: operationId, amount: roundMoney(amount), createdAt: new Date().toISOString(), collectorName: session?.name || '—' };
    }
    return poultryRequest<PoultryPaymentResult>(path, { method: 'POST', body: JSON.stringify({ amount }) });
  },
  async addManualDebt(customerId: string, amount: number, note: string) {
    const path = '/customers/' + encodeURIComponent(customerId) + '/manual-debt';
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const operationId = await queueXStoreOfflineOperation('/api/xstore/poultry' + path, { amount, note });
      const session = await getCachedXStoreApiResponse<{ name?: string }>('/api/xstore/session');
      return { id: operationId, amount: roundMoney(amount), createdAt: new Date().toISOString(), collectorName: session?.name || '—' };
    }
    return poultryRequest<PoultryPaymentResult>(path, { method: 'POST', body: JSON.stringify({ amount, note }) });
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
  addFarmEntry(input:{productName:string;quantityKg:number;unitCost:number;note?:string}){return poultryRequest<{id:string;productName:string;quantityKg:number;unitCost:number;note:string|null;createdAt:string}>('/farm/entries',{method:'POST',body:JSON.stringify(input)});},
  notifications() {
    return poultryRequest<PoultryNotification[]>('/notifications');
  },
};
