"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiUrl, fetchApi, formatApiError } from "@/lib/api";
import ShopFinder, { normalizeShopQuery, type ShopSearchOutcome } from "./shop-finder";
import type { CustomerPublic, PortalOrderPublic, ShopProductPublic } from "@/lib/types";

type PortalTab = "availability" | "order_now" | "my_orders";

type ShopAccountLedgerRow = {
  id: number;
  entry_type: "bill" | "payment" | "credit_note" | "opening_balance" | string;
  label: string;
  amount: string;
  signed_amount: string;
  running_balance: string;
  description: string | null;
  payment_ref: string | null;
  reverses_entry_id: number | null;
  date: string;
};

type ShopAccountPublic = {
  money: { pending: string };
  ledger: ShopAccountLedgerRow[];
};

/** WhatsApp business number. Customers call this to book from the godown. */
const GODOWN_PHONES = [
  { display: "0731 2506986", tel: "tel:07312506986" },
  { display: "0731 2454565", tel: "tel:07312454565" },
  { display: "747 0548865", tel: "tel:+917470548865" },
  { display: "95167 89702", tel: "tel:+919516789702" },
];

/** Customer-facing: can they rely on us having units? */
function availabilityLine(s: string): { title: string; hint: string } {
  if (s === "in_stock")
    return { title: "In stock", hint: "We have this quantity. Add it to your bag." };
  if (s === "low_stock")
    return {
      title: "Low stock",
      hint: "We don't have this quantity. Alternatives with enough stock are beside it.",
    };
  if (s === "out_of_stock")
    return {
      title: "Out of stock",
      hint: "ये आइटम अभी स्टॉक में नहीं है। कृपया इस नंबर पर गोदाम पर संपर्क करें।",
    };
  return { title: "Unknown", hint: "" };
}

function orderBadgeClass(status: string): string {
  if (status === "dispatched" || status === "shipped") return "bg-blue-100 text-blue-900";
  if (status === "billed") return "bg-purple-100 text-purple-900";
  if (status === "confirmed") return "bg-indigo-100 text-indigo-900";
  if (status === "cancelled") return "bg-neutral-200 text-neutral-800";
  return "bg-amber-100 text-amber-900";
}

function statusBadge(status: string): string {
  const m: Record<string, string> = {
    new: "New",
    confirmed: "Confirmed",
    billed: "Billed",
    dispatched: "Dispatched",
    shipped: "Dispatched",
    cancelled: "Cancelled",
  };
  return m[status] ?? status;
}

const TOKEN_KEY = "token";

function readSavedToken(): string | null {
  try {
    const saved = localStorage.getItem(TOKEN_KEY);
    if (saved) return saved;
    const older = sessionStorage.getItem(TOKEN_KEY);
    if (older) {
      localStorage.setItem(TOKEN_KEY, older);
      sessionStorage.removeItem(TOKEN_KEY);
      return older;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function saveToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

function clearSavedToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

function fmtTs(iso: string): string {
  try {
    const d = new Date(iso);
    return isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  } catch {
    return iso;
  }
}

function fmtDate(iso: string): string {
  try {
    const d = new Date(iso);
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { dateStyle: "medium" });
  } catch {
    return iso;
  }
}

/** Cart qty cap when exact stock is not exposed in the shop UI (server still validates). */
const MAX_ORDER_QTY = 100_000_000;
const QTY_CHOICES = [50, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000];

function AmazonQty({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const known = QTY_CHOICES.map(String);
  const custom = value !== "" && !known.includes(value);
  const [other, setOther] = useState(custom);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <select
        aria-label="Quantity"
        value={known.includes(value) && !other ? value : "other"}
        onChange={(e) => {
          if (e.target.value === "other") {
            setOther(true);
            onChange("");
            return;
          }
          setOther(false);
          onChange(e.target.value);
        }}
        className="h-12 min-w-[6.5rem] rounded-xl border border-stone-300 bg-gradient-to-b from-white to-stone-50 px-3 text-sm font-semibold text-jc-ink shadow-sm transition hover:border-stone-400 focus:border-jc-brand focus:outline-none focus:ring-2 focus:ring-jc-brand/20"
      >
        {QTY_CHOICES.map((n) => (
          <option key={n} value={n}>
            Qty: {n}
          </option>
        ))}
        <option value="other">Other</option>
      </select>
      {other || custom ? (
        <input
          type="number"
          min={50}
          step={50}
          inputMode="numeric"
          placeholder="50"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-12 w-24 rounded-xl border border-stone-300 px-3 text-right text-sm font-semibold focus:border-jc-brand focus:outline-none focus:ring-2 focus:ring-jc-brand/20"
          aria-label="Type a quantity in multiples of 50"
        />
      ) : null}
    </div>
  );
}

function altProduct(a: ShopProductPublic["alternatives"][number]): ShopProductPublic {
  return {
    catalog_product_id: a.catalog_product_id,
    our_product_id: a.our_product_id,
    image_url: a.image_url,
    selling_price: a.selling_price || "0",
    stock_status: a.stock_status || "in_stock",
    quantity_on_hand: a.quantity_on_hand ?? 0,
    marking: null,
    alternatives: [],
  };
}

function stockForWanted(onHand: number, wanted: number): string {
  if (onHand <= 0) return "out_of_stock";
  if (wanted > onHand) return "low_stock";
  return "in_stock";
}

function ProductTile({
  p,
  onAdd,
  compact = false,
}: {
  p: ShopProductPublic;
  onAdd: () => void;
  compact?: boolean;
}) {
  const avail = availabilityLine(p.stock_status);
  const canOrder = Number(p.quantity_on_hand ?? 0) >= 50 && p.stock_status === "in_stock";
  return (
    <article className={`jc-rise flex h-full flex-col overflow-hidden border border-jc-border bg-white shadow-jc ring-1 ring-black/[0.03] ${compact ? "rounded-2xl" : "rounded-3xl transition duration-300 hover:-translate-y-1 hover:shadow-jc-lg"}`}>
      <div className={`relative w-full bg-gradient-to-b from-jc-bg-deep to-white ${compact ? "aspect-[5/3]" : "aspect-[4/3]"}`}>
        {p.image_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={p.image_url} alt={p.our_product_id} className={`h-full w-full object-contain ${compact ? "p-2" : "p-4 transition duration-500 hover:scale-[1.03]"}`} />
        ) : (
          <div className={`flex h-full items-center justify-center text-sm text-jc-muted ${compact ? "min-h-[96px]" : "min-h-[180px]"}`}>Photo coming soon</div>
        )}
        <span className={`absolute left-3 top-3 rounded-full px-3 py-1 text-xs font-bold ring-1 ${stockPillClass(p.stock_status)}`}>
          {avail.title}
        </span>
      </div>
      <div className={`flex flex-1 flex-col gap-3 ${compact ? "p-3" : "p-4 sm:p-5"}`}>
        <p className={`font-display font-semibold leading-snug text-jc-ink ${compact ? "text-base" : "text-xl"}`}>{p.our_product_id}</p>
        {p.marking ? <p className="text-sm font-semibold leading-relaxed text-amber-800">{p.marking}</p> : null}
        {compact ? null : <p className="text-sm leading-relaxed text-jc-muted">{avail.hint}</p>}
        <div className="mt-auto pt-1">
          {canOrder ? (
            <button
              type="button"
              onClick={onAdd}
              className="h-12 w-full rounded-xl bg-jc-accent text-sm font-bold text-white shadow-md transition hover:bg-jc-accent-hover active:scale-[0.98]"
            >
              Add to bag
            </button>
          ) : (
            <p className="text-sm font-semibold text-stone-500">Not enough for this quantity.</p>
          )}
        </div>
      </div>
    </article>
  );
}

function stockPillClass(status: string): string {
  if (status === "in_stock") return "bg-emerald-100 text-emerald-900 ring-emerald-200/70";
  if (status === "low_stock") return "bg-amber-100 text-amber-900 ring-amber-200/70";
  if (status === "out_of_stock") return "bg-stone-100 text-stone-600 ring-stone-200/70";
  return "bg-stone-100 text-stone-700 ring-stone-200/70";
}

function profileInitials(name: string | undefined): string {
  const n = (name ?? "").trim();
  if (!n) return "JC";
  const parts = n.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const a = parts[0]?.[0];
    const b = parts[parts.length - 1]?.[0];
    if (a && b) return (a + b).toUpperCase();
  }
  return n.slice(0, 2).toUpperCase();
}

function ShopTab(props: {
  active: boolean;
  onClick: () => void;
  icon: string;
  title: string;
  subtitle: string;
  badge?: number;
  "data-testid"?: string;
}) {
  const { active, onClick, icon, title, subtitle, badge, "data-testid": dataTestId } = props;
  return (
    <button
      type="button"
      data-testid={dataTestId}
      onClick={onClick}
      className={`flex min-h-[4.5rem] w-full snap-start items-center gap-3 rounded-2xl border px-3 py-3 text-left shadow-sm transition sm:min-h-0 sm:flex-1 sm:px-4 ${
        active
          ? "border-jc-brand/40 bg-jc-brand text-white shadow-md ring-2 ring-jc-brand/25"
          : "border-jc-border bg-white text-jc-ink hover:border-jc-brand/30 hover:bg-jc-bg hover:shadow"
      }`}
    >
      <span className="text-2xl leading-none" aria-hidden>
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-sm font-semibold ${active ? "text-white" : "text-jc-ink"}`}>{title}</span>
        <span className={`mt-0.5 block truncate text-xs ${active ? "text-white/85" : "text-jc-muted"}`}>
          {subtitle}
        </span>
      </span>
      {badge != null && badge > 0 ? (
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-bold tabular-nums ${
            active ? "bg-white/25 text-white" : "bg-jc-brand/10 text-jc-brand"
          }`}
        >
          {badge}
        </span>
      ) : null}
    </button>
  );
}

export default function CustomerPortalPage() {
  const [msg, setMsg] = useState("");
  const [ok, setOk] = useState("");
  const [profile, setProfile] = useState<CustomerPublic | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [account, setAccount] = useState<ShopAccountPublic | null>(null);
  const [accountErr, setAccountErr] = useState("");
  const [statementOpen, setStatementOpen] = useState(false);

  const [portalTab, setPortalTab] = useState<PortalTab>("availability");

  const [stockPopup, setStockPopup] = useState(false);
  const [shopResults, setShopResults] = useState<ShopProductPublic[]>([]);
  const [shopWanted, setShopWanted] = useState(0);
  const [finderReset, setFinderReset] = useState(0);
  const [shopLoading, setShopLoading] = useState(false);
  const [shopErr, setShopErr] = useState("");
  const [shopDidSearch, setShopDidSearch] = useState(false);
  const searchSeq = useRef(0);

  const [cart, setCart] = useState<Record<number, { p: ShopProductPublic; qty: number }>>({});
  const [orderMsg, setOrderMsg] = useState("");
  const [orderSubmitting, setOrderSubmitting] = useState(false);
  const [orderNotes, setOrderNotes] = useState("");

  const [myOrders, setMyOrders] = useState<PortalOrderPublic[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersErr, setOrdersErr] = useState("");
  const [orderStatusFilter, setOrderStatusFilter] = useState<string>("");

  const loadMe = useCallback(async (t: string) => {
    const headers = { Authorization: `Bearer ${t}` };
    const r = await fetchApi(apiUrl("auth/me"), { headers });
    const me = await r.json().catch(() => null);
    if (r.ok && me) {
      setProfile(me as CustomerPublic);
    } else {
      setProfile(null);
      setAccount(null);
      setAccountErr("");
      return;
    }
    try {
      const accountRes = await fetchApi(apiUrl("shop/account"), { headers });
      const accountData = await accountRes.json().catch(() => null);
      if (accountRes.ok && accountData) {
        setAccount(accountData as ShopAccountPublic);
        setAccountErr("");
      } else {
        setAccount(null);
        setAccountErr("Balance could not be loaded.");
      }
    } catch {
      setAccount(null);
      setAccountErr("Balance could not be loaded.");
    }
  }, []);

  const [docBusy, setDocBusy] = useState<string | null>(null);

  async function openDocument(key: string, path: string) {
    if (!token) return;
    setOrdersErr("");
    setDocBusy(key);
    const popup = window.open("about:blank", "_blank");
    try {
      const r = await fetchApi(apiUrl(path), { headers: { Authorization: `Bearer ${token}` } });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        popup?.close();
        setOrdersErr(formatApiError(data) || r.statusText);
        return;
      }
      const url = (data as { document_url?: string }).document_url;
      if (!url) {
        popup?.close();
        setOrdersErr("Document is not ready yet.");
        return;
      }
      if (popup) popup.location.href = url;
      else window.location.href = url;
    } finally {
      setDocBusy(null);
    }
  }

  const loadMyOrders = useCallback(async (t: string, statusFilter?: string) => {
    setOrdersErr("");
    setOrdersLoading(true);
    try {
      const sf = (statusFilter ?? "").trim();
      const qs =
        sf && sf !== "all" ? `?${new URLSearchParams({ status: sf }).toString()}` : "";
      const r = await fetchApi(apiUrl(`shop/orders${qs}`), { headers: { Authorization: `Bearer ${t}` } });
      const data = await r.json().catch(() => null);
      if (!r.ok) {
        setOrdersErr(formatApiError(data) || r.statusText);
        setMyOrders([]);
        return;
      }
      setMyOrders(Array.isArray(data) ? (data as PortalOrderPublic[]) : []);
    } finally {
      setOrdersLoading(false);
    }
  }, []);

  useEffect(() => {
    try {
      const t = readSavedToken();
      if (t) {
        setToken(t);
        void loadMe(t);
      }
    } catch {
      /* ignore */
    }
  }, [loadMe]);

  useEffect(() => {
    if (!token || portalTab !== "my_orders") return;
    void loadMyOrders(token, orderStatusFilter);
  }, [token, portalTab, orderStatusFilter, loadMyOrders]);

  const loadShop = useCallback(async (query: string, qty: number): Promise<ShopSearchOutcome> => {
    if (!token) return "error";
    const q = normalizeShopQuery(query);
    const seq = ++searchSeq.current;
    setShopErr("");
    setShopResults([]);
    setShopDidSearch(false);
    setShopLoading(true);
    try {
      const p = new URLSearchParams();
      p.set("q", q);
      p.set("qty", String(qty));
      const r = await fetchApi(apiUrl(`shop/products/search?${p}`), {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await r.json().catch(() => null);
      if (seq !== searchSeq.current) return "stale";
      if (!r.ok || !q) {
        setShopErr("Could not load. Try again.");
        setShopResults([]);
        return "error";
      }
      setShopResults(Array.isArray(data) ? (data as ShopProductPublic[]) : []);
      setShopWanted(qty);
      setShopDidSearch(true);
      setShopErr("");
      return "ok";
    } catch {
      if (seq !== searchSeq.current) return "stale";
      setShopErr("Could not load. Try again.");
      setShopResults([]);
      return "error";
    } finally {
      if (seq === searchSeq.current) setShopLoading(false);
    }
  }, [token]);

  const invalidateShop = useCallback(() => {
    searchSeq.current += 1;
    setShopLoading(false);
    setShopResults([]);
    setShopErr("");
    setShopDidSearch(false);
  }, []);

  function qtyTooHigh(n: number, onHand: number) {
    if (!Number.isFinite(n) || n < 50 || n % 50 !== 0 || n > MAX_ORDER_QTY) {
      setStockPopup(false);
      setOrderMsg("Quantity must be a multiple of 50.");
      return true;
    }
    if (n > onHand) {
      setOrderMsg("");
      setStockPopup(true);
      return true;
    }
    setOrderMsg("");
    setStockPopup(false);
    return false;
  }

  function addProductToCart(p: ShopProductPublic, qtyStr: string) {
    const n = Math.floor(Number(qtyStr));
    const onHand = Number(p.quantity_on_hand ?? 0);
    if (qtyTooHigh(n, onHand)) return;
    const existing = cart[p.catalog_product_id];
    const merged = (existing?.qty ?? 0) + n;
    if (merged > onHand) {
      setStockPopup(true);
      return;
    }
    setCart((prev) => ({
      ...prev,
      [p.catalog_product_id]: { p, qty: merged },
    }));
    setFinderReset((n) => n + 1);
  }

  function setLineQty(catalogProductId: number, qtyStr: string) {
    const row = cart[catalogProductId];
    if (!row) return;
    const n = Math.floor(Number(qtyStr));
    const onHand = Number(row.p.quantity_on_hand ?? 0);
    if (qtyTooHigh(n, onHand)) return;
    setCart((prev) => ({
      ...prev,
      [catalogProductId]: { ...row, qty: n },
    }));
  }

  function removeLine(catalogProductId: number) {
    setCart((prev) => {
      const next = { ...prev };
      delete next[catalogProductId];
      return next;
    });
  }

  async function placeOrder() {
    setOrderMsg("");
    if (!token) return;
    const lines = Object.values(cart).map((row) => ({
      catalog_product_id: row.p.catalog_product_id,
      quantity: row.qty,
    }));
    if (lines.length < 1) {
      setOrderMsg("Add at least one item to your bag first.");
      return;
    }
    if (lines.some((ln) => ln.quantity < 50 || ln.quantity % 50 !== 0)) {
      setOrderMsg("Quantity must be a multiple of 50.");
      return;
    }
    if (Object.values(cart).some((row) => row.p.stock_status !== "in_stock" || row.qty > Number(row.p.quantity_on_hand ?? 0))) {
      setOrderMsg("Call the godown. We do not have enough stock for an item in the bag.");
      return;
    }
    setOrderSubmitting(true);
    try {
      const r = await fetchApi(apiUrl("shop/orders"), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ lines, customer_notes: orderNotes.trim() || null }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        setOrderMsg(formatApiError(data) || r.statusText);
        return;
      }
      setCart({});
      setOrderNotes("");
      setOrderMsg(`Order #${(data as { id?: number }).id ?? ""} received. We’ll message you on WhatsApp shortly.`);
      void loadMyOrders(token, orderStatusFilter);
      setPortalTab("my_orders");
    } finally {
      setOrderSubmitting(false);
    }
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMsg("");
    setOk("");
    setProfile(null);
    const fd = new FormData(e.currentTarget);
    const phone = String(fd.get("phone") || "");
    const password = String(fd.get("password") || "");

    const r = await fetchApi(apiUrl("auth/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, password }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMsg(formatApiError(data) || r.statusText);
      return;
    }
    const t = data.access_token as string;
    saveToken(t);
    setToken(t);
    setOk("Welcome — you're signed in.");
    await loadMe(t);
  }

  function logout() {
    try {
      clearSavedToken();
    } catch {
      /* ignore */
    }
    setToken(null);
    setProfile(null);
    setAccount(null);
    setAccountErr("");
    setStatementOpen(false);
    setOk("");
    searchSeq.current += 1;
    setShopResults([]);
    setShopWanted(0);
    setShopErr("");
    setShopDidSearch(false);
    setShopLoading(false);
    setCart({});
    setMyOrders([]);
    setPortalTab("availability");
  }

  const cartLines = Object.values(cart);
  const cartTotal = cartLines.reduce((sum, row) => {
    const unit = parseFloat(row.p.selling_price || "0") || 0;
    return sum + unit * row.qty;
  }, 0);
  const reversedPaymentIds = new Set(
    (account?.ledger ?? [])
      .map((row) => row.reverses_entry_id)
      .filter((id): id is number => id != null),
  );
  const lastPayment =
    account?.ledger.find(
      (row) => row.entry_type === "payment" && !reversedPaymentIds.has(row.id),
    ) ?? null;
  const statementRows = account?.ledger ? [...account.ledger].reverse() : [];

  return (
    <div className="mx-auto max-w-6xl space-y-8 pb-6 sm:pb-2">
      {!token ? (
        <section className="overflow-hidden rounded-3xl border border-jc-border/80 bg-jc-card shadow-jc-lg ring-1 ring-black/[0.04] lg:flex lg:min-h-[440px]">
          <div className="relative flex flex-col justify-center overflow-hidden bg-gradient-to-br from-jc-brand via-[#5a1a0a] to-jc-accent px-8 py-10 text-white lg:w-[44%] lg:shrink-0">
            <div
              className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-white/10 blur-2xl"
              aria-hidden
            />
            <div
              className="pointer-events-none absolute -bottom-20 -left-10 h-56 w-56 rounded-full bg-black/20 blur-2xl"
              aria-hidden
            />
            <div className="relative z-10">
              <p className="text-xs font-semibold uppercase tracking-[0.25em] text-white/70">Customer shop</p>
              <h2 className="mt-3 font-display text-3xl font-semibold leading-tight sm:text-4xl">Welcome back</h2>
              <p className="mt-4 max-w-sm text-sm leading-relaxed text-white/90">
                Sign in, search our catalogue, fill your bag, and send your order. We confirm on WhatsApp.
              </p>
              <ul className="mt-8 space-y-2.5 text-sm text-white/90">
                <li className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/15 text-xs">✓</span>
                  Search by code or name
                </li>
                <li className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/15 text-xs">✓</span>
                  See stock before you order
                </li>
                <li className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white/15 text-xs">✓</span>
                  Track delivery here
                </li>
              </ul>
            </div>
          </div>
          <div className="flex flex-1 flex-col justify-center px-6 py-8 sm:px-10 lg:py-12">
            <form onSubmit={onSubmit} className="mx-auto w-full max-w-md space-y-5">
              <label className="block text-sm font-medium text-jc-ink">
                Mobile number
                <input
                  name="phone"
                  data-testid="portal-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  required
                  className="mt-2 w-full rounded-xl border border-jc-border bg-white px-4 py-3.5 text-sm shadow-sm outline-none ring-jc-accent/30 transition focus:border-jc-brand focus:ring-2"
                />
              </label>
              <label className="block text-sm font-medium text-jc-ink">
                Password
                <input
                  name="password"
                  data-testid="portal-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  className="mt-2 w-full rounded-xl border border-jc-border bg-white px-4 py-3.5 text-sm shadow-sm outline-none ring-jc-accent/30 transition focus:border-jc-brand focus:ring-2"
                />
              </label>
              <button
                type="submit"
                className="w-full rounded-xl bg-jc-brand px-4 py-3.5 text-sm font-semibold text-white shadow-lg transition hover:bg-jc-brand-light sm:w-auto sm:min-w-[180px]"
              >
                Sign in
              </button>
            </form>
            {msg ? (
              <p className="mx-auto mt-6 max-w-md rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                {msg}
              </p>
            ) : null}
          </div>
        </section>
      ) : (
        <div className="space-y-6">
          <div className="overflow-hidden rounded-3xl border border-jc-border/80 bg-jc-card shadow-jc ring-1 ring-black/[0.03]">
            <div className="flex flex-col gap-4 bg-gradient-to-r from-jc-bg-deep/90 via-white to-jc-bg/40 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
              <div className="flex min-w-0 items-center gap-4">
                <div
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-jc-brand to-jc-accent font-display text-base font-bold text-white shadow-md"
                  aria-hidden
                >
                  {profileInitials(profile?.name)}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-medium uppercase tracking-wide text-jc-muted">Hello</p>
                  <p className="truncate font-display text-xl font-semibold text-jc-ink">{profile?.name ?? "…"}</p>
                  {profile ? (
                    <p className="mt-1 truncate text-sm text-jc-muted">
                      {profile.company_name ? `${profile.company_name} · ` : null}
                      {profile.city ?? ""}
                      {profile.phone ? ` · ${profile.phone}` : null}
                    </p>
                  ) : (
                    <p className="mt-1 text-sm text-jc-muted">Loading your account…</p>
                  )}
                  {profile ? (
                    accountErr ? (
                      <p className="mt-3 text-sm font-medium text-red-700">{accountErr}</p>
                    ) : account ? (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setStatementOpen(true)}
                          className="rounded-2xl border border-jc-border bg-white/85 px-4 py-3 text-left shadow-sm transition hover:bg-white"
                        >
                          <span className="block text-[11px] font-semibold uppercase tracking-wide text-jc-muted">Pending</span>
                          <span className="mt-1 block text-sm font-semibold tabular-nums text-jc-ink">₹{account.money.pending}</span>
                        </button>
                        {lastPayment ? (
                          <div className="rounded-2xl border border-jc-border bg-white/70 px-4 py-3 shadow-sm">
                            <span className="block text-[11px] font-semibold uppercase tracking-wide text-jc-muted">Last payment</span>
                            <span className="mt-1 block text-sm font-semibold text-jc-ink">
                              ₹{lastPayment.amount} on {fmtDate(lastPayment.date)}
                            </span>
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <p className="mt-3 text-sm text-jc-muted">Loading balance…</p>
                    )
                  ) : null}
                </div>
              </div>
              <button
                type="button"
                onClick={logout}
                className="shrink-0 self-start rounded-xl border border-jc-border bg-white/80 px-4 py-2.5 text-sm font-medium text-jc-muted shadow-sm transition hover:bg-white hover:text-jc-ink sm:self-auto"
              >
                Sign out
              </button>
            </div>
          </div>
          {ok ? (
            <p className="rounded-2xl border border-emerald-200 bg-emerald-50/95 px-4 py-3 text-sm text-emerald-900 shadow-sm">
              {ok}
            </p>
          ) : null}

          <nav className="-mx-1 flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 sm:mx-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:pb-0">
            <ShopTab
              active={portalTab === "availability"}
              onClick={() => setPortalTab("availability")}
              icon="🔍"
              title="Browse shop"
              subtitle="Search & add to bag"
              data-testid="portal-tab-browse"
            />
            <ShopTab
              active={portalTab === "order_now"}
              onClick={() => setPortalTab("order_now")}
              icon="🛒"
              title="Your bag"
              subtitle="Review & place order"
              badge={cartLines.length > 0 ? cartLines.length : undefined}
              data-testid="portal-tab-bag"
            />
            <ShopTab
              active={portalTab === "my_orders"}
              onClick={() => setPortalTab("my_orders")}
              icon="📦"
              title="Your orders"
              subtitle="Track & confirm"
              data-testid="portal-tab-orders"
            />
          </nav>

          <div className={portalTab === "availability" ? "" : "hidden"}>
            <div
              className={`relative rounded-3xl border border-jc-border/80 bg-jc-card shadow-jc-lg ring-1 ring-black/[0.03] ${cartLines.length > 0 ? "pb-28" : ""}`}
            >
              <div className="px-5 pb-3 pt-4 sm:px-8">
                <h3 className="font-display text-lg font-semibold text-jc-ink">Find products</h3>
                <p className="mt-1 text-sm text-jc-muted">Type the item, then say how many.</p>
              </div>
              <ShopFinder
                token={token}
                active={portalTab === "availability"}
                loadFailed={shopErr !== ""}
                onSearch={loadShop}
                onInvalidate={invalidateShop}
                resetAfterAdd={finderReset}
              />

              {shopLoading ? (
                <div className="grid gap-6 px-5 py-6 sm:grid-cols-2 sm:px-8">
                  {[0, 1, 2, 3].map((i) => (
                    <div
                      key={i}
                      className="animate-pulse overflow-hidden rounded-3xl border border-jc-border/60 bg-jc-bg-deep/30"
                    >
                      <div className="aspect-square bg-jc-bg-deep/50" />
                      <div className="space-y-3 p-5">
                        <div className="h-4 w-3/4 max-w-[12rem] rounded-lg bg-jc-border/90" />
                        <div className="h-4 w-1/3 max-w-[5rem] rounded-lg bg-jc-border/80" />
                        <div className="h-9 w-full rounded-xl bg-jc-border/70" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}

              {!shopLoading && shopResults.length > 0 ? (
                <div className="space-y-10 px-5 py-6 sm:px-8">
                  {shopResults.map((p) => {
                    const wanted = shopWanted;
                    const live = stockForWanted(Number(p.quantity_on_hand ?? 0), wanted);
                    const shown = { ...p, stock_status: live };
                    const short = live !== "in_stock";
                    const alts = (p.alternatives || []).filter((a) => Number(a.quantity_on_hand ?? 0) > wanted);
                    return (
                      <section
                        key={p.catalog_product_id}
                        className={short ? "grid items-start gap-4 lg:grid-cols-[minmax(220px,280px)_minmax(0,1fr)]" : ""}
                      >
                        <div className={short ? "max-w-sm" : "mx-auto max-w-xl"}>
                          <ProductTile
                            compact={short}
                            p={shown}
                            onAdd={() => addProductToCart(shown, String(wanted))}
                          />
                        </div>
                        {short ? (
                          <div className="min-w-0 rounded-2xl border border-amber-200/80 bg-amber-50/40 p-3 sm:p-4">
                            <h3 className="font-display text-base font-semibold text-jc-ink">
                              Alternatives with more than {wanted} in stock
                            </h3>
                            {alts.length === 0 ? (
                              <p className="mt-2 text-sm text-jc-muted">No alternative has more than this quantity.</p>
                            ) : (
                              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                {alts.map((a) => {
                                  const alt = { ...altProduct(a), stock_status: "in_stock" };
                                  return (
                                    <ProductTile
                                      compact
                                      key={alt.catalog_product_id}
                                      p={alt}
                                      onAdd={() => addProductToCart(alt, String(wanted))}
                                    />
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </section>
                    );
                  })}
                </div>
              ) : null}

              {!shopLoading && shopDidSearch && !shopErr && shopResults.length === 0 ? (
                <p className="px-5 pb-6 text-sm font-medium text-jc-ink sm:px-8">No matches. Try another item number.</p>
              ) : null}

              {cartLines.length > 0 ? (
                <div className="sticky bottom-0 z-10 mx-3 mb-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-jc-border bg-white/95 px-4 py-3.5 shadow-2xl shadow-black/10 backdrop-blur-md sm:mx-6 sm:mb-4 sm:px-6">
                  <div className="text-sm text-jc-ink">
                    <span className="font-semibold">{cartLines.length}</span> item(s) in your bag
                  </div>
                  <button
                    type="button"
                    onClick={() => setPortalTab("order_now")}
                    className="rounded-xl bg-jc-accent px-5 py-2.5 text-sm font-semibold text-white shadow-md transition hover:bg-jc-accent-hover"
                  >
                    Go to bag
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          {portalTab === "order_now" ? (
            <div className="overflow-hidden rounded-3xl border border-jc-border/80 bg-jc-card shadow-jc-lg ring-1 ring-black/[0.03]">
              <div className="border-b border-jc-border/90 bg-gradient-to-r from-jc-bg-deep/80 to-white px-5 py-6 sm:px-8">
                <h3 className="font-display text-2xl font-semibold text-jc-ink">Your bag</h3>
                <p className="mt-1 max-w-2xl text-sm text-jc-muted">
                  Change quantities, then place your order. We confirm on WhatsApp if stock or price differs.
                </p>
              </div>
              <div className="space-y-6 p-5 sm:p-8">
                {orderMsg ? (
                  <p
                    className={`rounded-2xl border px-4 py-3 text-sm ${
                      orderMsg.startsWith("Order #")
                        ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                        : "border-red-200 bg-red-50 text-red-800"
                    }`}
                  >
                    {orderMsg}
                  </p>
                ) : null}
                {cartLines.length === 0 ? (
                  <div className="mt-10 flex flex-col items-center rounded-2xl border border-dashed border-jc-border bg-jc-bg/50 px-6 py-14 text-center">
                    <span className="text-5xl opacity-90" aria-hidden>
                      🛒
                    </span>
                    <p className="mt-4 font-display text-lg font-semibold text-jc-ink">Your bag is empty</p>
                    <p className="mt-2 max-w-sm text-sm text-jc-muted">
                      Go to <strong className="text-jc-ink">Browse shop</strong> and add products.
                    </p>
                    <button
                      type="button"
                      onClick={() => setPortalTab("availability")}
                      className="mt-6 rounded-xl bg-jc-brand px-6 py-3 text-sm font-semibold text-white shadow-md transition hover:bg-jc-brand-light"
                    >
                      Browse shop
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="mt-6 space-y-3 md:hidden">
                      {cartLines.map(({ p, qty }) => {
                        const unit = parseFloat(p.selling_price || "0") || 0;
                        const line = unit * qty;
                        const av = availabilityLine(p.stock_status);
                        return (
                          <div
                            key={p.catalog_product_id}
                            className="flex gap-3 rounded-2xl border border-jc-border bg-white p-3 shadow-sm"
                          >
                            <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-xl bg-jc-bg-deep/60 ring-1 ring-jc-border/80">
                              {p.image_url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={p.image_url}
                                  alt=""
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full items-center justify-center text-[10px] text-jc-muted">
                                  No photo
                                </div>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold leading-snug text-jc-ink">{p.our_product_id}</p>
                              <p className="mt-1 text-xs text-jc-muted">{av.title}</p>
                              <p className="mt-2 text-sm">
                                <span className="text-jc-muted">₹{p.selling_price}</span>
                                <span className="mx-1 text-jc-border">·</span>
                                <span className="font-semibold tabular-nums text-jc-brand">₹{line.toFixed(2)}</span>
                              </p>
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <AmazonQty
                                  value={String(qty)}
                                  onChange={(next) => setLineQty(p.catalog_product_id, next)}
                                />
                                <button
                                  type="button"
                                  className="text-xs font-semibold text-red-700 underline-offset-2 hover:underline"
                                  onClick={() => removeLine(p.catalog_product_id)}
                                >
                                  Remove
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="mt-6 hidden overflow-x-auto rounded-2xl border border-jc-border shadow-inner md:block">
                      <table className="w-full min-w-[640px] border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-jc-border bg-jc-bg-deep/70 text-left text-[11px] font-bold uppercase tracking-wide text-jc-muted">
                            <th className="px-4 py-3">Item</th>
                            <th className="px-4 py-3 text-right">Price</th>
                            <th className="px-4 py-3">Stock</th>
                            <th className="px-4 py-3 text-right">Qty</th>
                            <th className="px-4 py-3 text-right">Line</th>
                            <th className="px-4 py-3" />
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-jc-border bg-white">
                          {cartLines.map(({ p, qty }) => {
                            const unit = parseFloat(p.selling_price || "0") || 0;
                            const line = unit * qty;
                            const av = availabilityLine(p.stock_status);
                            return (
                              <tr key={p.catalog_product_id}>
                                <td className="px-4 py-3 font-medium text-jc-ink">{p.our_product_id}</td>
                                <td className="px-4 py-3 text-right tabular-nums">₹{p.selling_price}</td>
                                <td className="px-4 py-3 text-xs text-jc-muted">{av.title}</td>
                                <td className="px-4 py-3 text-right">
                                  <AmazonQty
                                    value={String(qty)}
                                    onChange={(next) => setLineQty(p.catalog_product_id, next)}
                                  />
                                </td>
                                <td className="px-4 py-3 text-right font-medium tabular-nums text-jc-ink">
                                  ₹{line.toFixed(2)}
                                </td>
                                <td className="px-4 py-3">
                                  <button
                                    type="button"
                                    className="text-xs font-semibold text-red-700 underline-offset-2 hover:underline"
                                    onClick={() => removeLine(p.catalog_product_id)}
                                  >
                                    Remove
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <div className="mt-6 flex flex-col gap-4 rounded-2xl border border-jc-border bg-gradient-to-br from-jc-bg/80 to-white p-5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex-1">
                        <p className="font-display text-lg font-semibold text-jc-ink">
                          Estimated total{" "}
                          <span className="text-2xl tabular-nums text-jc-brand">₹{cartTotal.toFixed(2)}</span>
                        </p>
                        <label className="mt-3 block text-sm text-jc-ink">
                          Order notes (optional)
                          <textarea
                            value={orderNotes}
                            onChange={(e) => setOrderNotes(e.target.value)}
                            rows={2}
                            placeholder="e.g. Please make it urgent / Send via XYZ transport"
                            className="mt-1 w-full rounded-xl border border-jc-border bg-white px-3 py-2 text-sm text-jc-ink placeholder-neutral-400 focus:outline-none focus:ring-1 focus:ring-jc-brand"
                          />
                        </label>
                      </div>
                      <button
                        type="button"
                        disabled={orderSubmitting}
                        onClick={() => void placeOrder()}
                        className="w-full rounded-xl bg-jc-brand py-3.5 text-sm font-semibold text-white shadow-lg transition hover:bg-jc-brand-light disabled:bg-neutral-300 sm:w-auto sm:min-w-[220px]"
                      >
                        {orderSubmitting ? "Sending…" : "Place order"}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : portalTab === "my_orders" ? (
            <div className="overflow-hidden rounded-3xl border border-jc-border/80 bg-jc-card shadow-jc-lg ring-1 ring-black/[0.03]">
              <div className="flex flex-col gap-4 border-b border-jc-border/90 bg-gradient-to-r from-white via-jc-bg/30 to-jc-bg-deep/40 px-5 py-6 sm:flex-row sm:items-center sm:justify-between sm:px-8">
                <div>
                  <h3 className="font-display text-2xl font-semibold text-jc-ink">Your orders</h3>
                  <p className="mt-1 text-xs text-jc-muted">
                    New, confirmed, billed, and dispatched. Download the receipt and the bill here.
                  </p>
                </div>
                <button
                  type="button"
                  className="shrink-0 self-start rounded-xl border border-jc-border bg-white px-4 py-2.5 text-xs font-semibold text-jc-muted shadow-sm transition hover:bg-jc-bg sm:self-auto"
                  onClick={() => token && void loadMyOrders(token, orderStatusFilter)}
                >
                  Refresh
                </button>
              </div>
              <div className="p-5 sm:p-8">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-xs font-semibold uppercase tracking-wide text-jc-muted">Filter</span>
                  <select
                    value={orderStatusFilter}
                    onChange={(e) => setOrderStatusFilter(e.target.value)}
                    className="rounded-xl border border-jc-border bg-white px-4 py-2.5 text-sm font-medium text-jc-ink shadow-sm"
                  >
                    <option value="">All statuses</option>
                    <option value="new">New</option>
                    <option value="confirmed">Confirmed</option>
                    <option value="billed">Billed</option>
                    <option value="dispatched">Dispatched</option>
                    <option value="cancelled">Cancelled</option>
                  </select>
                </div>
                {ordersErr ? (
                  <p className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{ordersErr}</p>
                ) : null}
                {ordersLoading ? (
                  <div className="mt-6 space-y-4" aria-busy="true">
                    {[0, 1, 2].map((i) => (
                      <div
                        key={i}
                        className="h-28 animate-pulse rounded-2xl border border-jc-border/60 bg-jc-bg-deep/40"
                      />
                    ))}
                  </div>
                ) : myOrders.length === 0 ? (
                  <div className="mt-10 flex flex-col items-center rounded-2xl border border-dashed border-jc-border bg-jc-bg/40 px-6 py-14 text-center">
                    <span className="text-5xl" aria-hidden>
                      📦
                    </span>
                    <p className="mt-4 font-display text-lg font-semibold text-jc-ink">No orders yet</p>
                    <p className="mt-2 max-w-sm text-sm text-jc-muted">Place an order from Your bag — it will show up here.</p>
                  </div>
                ) : (
                  <ul className="mt-6 space-y-4">
                    {myOrders.map((o) => (
                      <li
                        key={o.id}
                        className="overflow-hidden rounded-2xl border border-jc-border/90 bg-white shadow-jc ring-1 ring-black/[0.03] sm:rounded-3xl"
                      >
                        <div className="border-l-4 border-jc-brand bg-gradient-to-r from-jc-bg/50 to-white px-4 py-4 sm:px-6 sm:py-5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-display text-lg font-semibold text-jc-ink">Order #{o.id}</span>
                            <span
                              className={`rounded-full px-3 py-1 text-xs font-bold ${orderBadgeClass(o.status)}`}
                            >
                              {statusBadge(o.status)}
                            </span>
                          </div>
                          <p className="mt-2 text-sm text-jc-muted">
                            {fmtTs(o.placed_at)}
                            {" · "}
                            Total{" "}
                            <span className="text-base font-bold tabular-nums text-jc-ink">₹{o.total_amount}</span>
                          </p>
                          <ul className="mt-4 space-y-2 border-t border-jc-border/70 pt-4 text-sm text-jc-ink">
                            {o.items.map((it) => (
                              <li
                                key={`${o.id}-${it.catalog_product_id}`}
                                className="flex flex-wrap justify-between gap-2 rounded-lg bg-white/60 px-2 py-1.5"
                              >
                                <span className="font-medium">{it.our_product_id}</span>
                                <span className="tabular-nums text-jc-muted">
                                  × {it.quantity}{" "}
                                  <span className="text-xs">(@ ₹{it.unit_price})</span>
                                </span>
                              </li>
                            ))}
                          </ul>
                          <div className="mt-4 flex flex-wrap gap-2">
                            {o.has_order_document ? (
                              <button
                                type="button"
                                disabled={docBusy === `order-${o.id}`}
                                className="rounded-xl border-2 border-jc-brand bg-white px-4 py-2 text-sm font-bold text-jc-brand shadow-sm transition hover:bg-jc-bg disabled:opacity-50"
                                onClick={() => void openDocument(`order-${o.id}`, `shop/orders/${o.id}/document`)}
                              >
                                {docBusy === `order-${o.id}` ? "Opening…" : "Order receipt"}
                              </button>
                            ) : null}
                            {o.bills.map((b) => (
                              <button
                                key={b.id}
                                type="button"
                                disabled={docBusy === `bill-${b.id}`}
                                className="rounded-xl border border-jc-border bg-white px-4 py-2 text-sm font-semibold text-jc-ink shadow-sm transition hover:bg-jc-bg disabled:opacity-50"
                                onClick={() => void openDocument(`bill-${b.id}`, `shop/bills/${b.id}/document`)}
                              >
                                {docBusy === `bill-${b.id}` ? "Opening…" : `Bill ${b.bill_number}`}
                              </button>
                            ))}
                          </div>
                          {o.bills.some((b) => b.receipt_number) ? (
                            <p className="mt-3 text-xs text-jc-muted">
                              Transport receipt{" "}
                              <span className="font-semibold text-jc-ink">
                                {o.bills.map((b) => b.receipt_number).filter(Boolean).join(", ")}
                              </span>
                            </p>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
        </div>
      )}
      {stockPopup ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-4 sm:items-center" onClick={() => setStockPopup(false)}>
          <div className="jc-pop w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <p className="font-display text-2xl font-semibold text-jc-ink">Low stock</p>
            <p className="mt-3 text-base font-semibold leading-relaxed text-amber-950">
              ये आइटम पर्याप्त मात्रा में उपलब्ध नहीं है। मात्रा कम करें, या गोदाम पर कॉल करें।
            </p>
            <div className="mt-4 grid gap-2">
              {GODOWN_PHONES.map((phone) => (
                <a key={phone.tel} href={phone.tel} className="rounded-2xl border border-jc-border bg-jc-bg px-4 py-3 text-lg font-bold tracking-wide text-jc-brand transition hover:border-jc-brand/40 hover:bg-white">
                  {phone.display}
                </a>
              ))}
            </div>
            <button
              type="button"
              className="mt-5 h-12 w-full rounded-xl bg-jc-brand text-sm font-bold text-white"
              onClick={() => setStockPopup(false)}
            >
              OK
            </button>
          </div>
        </div>
      ) : null}
      {statementOpen && account ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-4 sm:items-center" onClick={() => setStatementOpen(false)}>
          <div className="jc-pop flex w-full max-w-3xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="border-b border-jc-border/80 bg-gradient-to-r from-jc-bg-deep/90 via-white to-jc-bg/40 px-5 py-5 sm:px-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.2em] text-jc-muted">Customer statement</p>
                  <p className="mt-2 font-display text-2xl font-semibold text-jc-ink">Pending ₹{account.money.pending}</p>
                </div>
                <button
                  type="button"
                  className="rounded-xl border border-jc-border bg-white px-4 py-2 text-sm font-medium text-jc-muted shadow-sm transition hover:bg-jc-bg hover:text-jc-ink"
                  onClick={() => setStatementOpen(false)}
                >
                  Close
                </button>
              </div>
            </div>
            <div className="max-h-[70vh] space-y-3 overflow-y-auto p-5 sm:p-6">
              {statementRows.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-jc-border bg-jc-bg/40 px-4 py-6 text-center text-sm text-jc-muted">
                  No passbook entries yet.
                </p>
              ) : (
                statementRows.map((row, idx) => {
                  const detail = row.payment_ref ? `Receipt ${row.payment_ref}` : row.description || "";
                  return (
                    <div
                      key={`${row.entry_type}-${row.date}-${idx}`}
                      className="flex items-start justify-between gap-4 rounded-2xl border border-jc-border bg-jc-bg/30 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold uppercase tracking-wide text-jc-muted">{fmtDate(row.date)}</p>
                        <p className="mt-1 font-semibold text-jc-ink">{row.label}</p>
                        {detail ? <p className="mt-1 break-words text-xs text-jc-muted">{detail}</p> : null}
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="text-sm font-semibold tabular-nums text-jc-ink">₹{row.amount}</p>
                        <p className="mt-1 text-xs font-medium tabular-nums text-jc-muted">Balance ₹{row.running_balance}</p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
