"use client";

import { returnCredit } from "@/lib/return-credit";
import { useState, useEffect } from "react";
import { useSession } from "next-auth/react";
import {
  Search, ShoppingCart, Plus, Minus, Trash2, CheckCircle2,
  Loader2, Barcode, UserCircle, X, AlertTriangle, TrendingUp
} from "lucide-react";

interface CatalogItem {
  id: string;
  barcode: string;
  name: string;
  sellingPrice: string;
  buyingPrice: string;
  stockQty: number;
  cartKey: string;
  batchId: string;
  // Warranty can only be offered when the product is eligible AND this batch
  // came with supplier cover (warrantyMonths non-null).
  warrantyEligible?: boolean;
  requiresSerial?: boolean;
  warrantyMonths?: number | null;
}

interface CartItem {
  cartKey: string;
  batchId: string | null;
  id: string;
  name: string;
  price: number;
  buyingPrice: number;    
  quantity: number;
  maxStock: number;
  overridePrice?: number; 
  isReturn?: boolean;
  originalBillId?: string;
  originalBillItemId?: string;
  warrantyIds?: string[];

  // ── Warranty ──
  // supplierWarrantyMonths is what the supplier actually gave for this batch;
  // warrantyMonths is what the cashier is issuing (0 declines).
  supplierWarrantyMonths?: number | null;
  warrantyMonths?: number | null;
  requiresSerial?: boolean;
  serials?: string[];
}

interface IssuedWarranty {
  warrantyNumber: string;
  itemName: string;
  serialNumber: string | null;
  months: number;
  endDate: string;
}

interface InvoiceData {
  billNumber: string;
  items: CartItem[];
  subtotal: number;
  discount: number;
  totalAmount: number;
  amountPaid: number;
  date: string;
  warranties: IssuedWarranty[];
}

export default function BillingPage() {
  const { data: session } = useSession();
  return session?.user?.id ? <BillingRegister key={session.user.id} userId={session.user.id} role={session.user.role} /> : null;
}

function BillingRegister({ userId, role }: { userId: string; role: string }) {
  
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [searchTerm, setSearchBase] = useState("");
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [discount, setDiscount] = useState<string>("");
  const [amountPaid, setAmountPaid] = useState<string>("");

  const [editingPriceId, setEditingPriceId] =  useState<string | null>(null);
  const [showBatchPopup, setShowBatchPopup] = useState(false);
  const [batchSelectionItems, setBatchSelectionItems] = useState<CatalogItem[]>([]);

  const [customerQuery, setCustomerQuery] = useState("");
  const [matchedQuery, setMatchedQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<any[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<any | null>(null);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);

  const [isQuickAddOpen, setIsQuickAddOpen] = useState(false);
  const [newCusName, setNewCusName] = useState("");
  const [newCusNic, setNewCusNic] = useState("");
  const [newCusPhone, setNewCusPhone] = useState("");
  const [quickAddLoading, setQuickAddLoading] = useState(false);
  const [quickAddError, setQuickAddError] = useState("");

  const [isProcessing, setIsProcessing] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [lastInvoice, setLastInvoice] = useState<InvoiceData | null>(null);

  // Return Module State
  const [isReturnModalOpen, setIsReturnModalOpen] = useState(false);
  const [returnInvoiceNumber, setReturnInvoiceNumber] = useState("");
  const [fetchedBill, setFetchedBill] = useState<any | null>(null);
  const [returnUnits, setReturnUnits] = useState<Record<string, string[]>>({});
  const [returnQuantities, setReturnQuantities] = useState<{ [itemId: string]: number }>({});
  const [returnLoading, setReturnLoading] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);

  // ==========================================
  // AUTO-SAVE DRAFT LOGIC
  // ==========================================
  const [isStateLoaded, setIsStateLoaded] = useState(false);

  // 1. Load Draft on Mount
  useEffect(() => {
    try {
      const savedCart = localStorage.getItem(`erp_cart:${userId}`);
      const savedCustomer = localStorage.getItem(`erp_customer:${userId}`);
      const savedDiscount = localStorage.getItem(`erp_discount:${userId}`);

      if (savedCart) setCart(JSON.parse(savedCart));
      if (savedCustomer) setSelectedCustomer(JSON.parse(savedCustomer));
      if (savedDiscount) setDiscount(savedDiscount);
    } catch {
      // Corrupt or unavailable storage must not stop the till opening.
      localStorage.removeItem(`erp_cart:${userId}`);
      localStorage.removeItem(`erp_customer:${userId}`);
      localStorage.removeItem(`erp_discount:${userId}`);
    }

    setIsStateLoaded(true);
  }, [userId]);

  /**
   * A restored draft holds prices and stock levels captured when the item was
   * added, which may be hours stale after a restock or another till's sale.
   * Reconcile it against the live catalogue rather than letting checkout fail
   * with an error the cashier cannot interpret.
   */
  useEffect(() => {
    if (!isStateLoaded || loadingCatalog || catalog.length === 0) return;

    setCart((prev) => {
      if (prev.length === 0) return prev;

      const dropped: string[] = [];
      const adjusted: string[] = [];

      const reconciled = prev.flatMap((line) => {
        if (line.isReturn) return [line];

        const live = catalog.find((c) => c.batchId === line.batchId && c.id === line.id);

        if (!live) {
          dropped.push(line.name);
          return [];
        }

        const price = parseFloat(live.sellingPrice);
        const maxStock = live.stockQty;
        const quantity = Math.min(line.quantity, maxStock);

        if (quantity !== line.quantity || price !== line.price) adjusted.push(line.name);

        const supplierWarrantyMonths =
          live.warrantyEligible && live.warrantyMonths ? live.warrantyMonths : null;

        return quantity > 0
          ? [
              {
                ...line,
                price,
                buyingPrice: parseFloat(live.buyingPrice),
                maxStock,
                quantity,
                // Warranty terms belong to the batch, so a restored draft takes
                // whatever that batch carries now rather than what it did when
                // the line was added.
                supplierWarrantyMonths,
                warrantyMonths: supplierWarrantyMonths
                  ? (line.warrantyMonths ?? supplierWarrantyMonths)
                  : null,
                requiresSerial: Boolean(
                  supplierWarrantyMonths && live.requiresSerial
                ),
                serials: supplierWarrantyMonths
                  ? resizeSerials(line.serials, quantity)
                  : [],
              },
            ]
          : (dropped.push(line.name), []);
      });

      if (dropped.length === 0 && adjusted.length === 0) return prev;

      const notes = [
        dropped.length ? `${dropped.join(", ")} no longer available` : "",
        adjusted.length ? `${adjusted.join(", ")} updated to current price/stock` : "",
      ].filter(Boolean);

      setMessage({ type: "error", text: `Saved cart adjusted: ${notes.join("; ")}.` });

      return reconciled;
    });
    // Runs once per catalogue load, not on every cart edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStateLoaded, loadingCatalog, catalog]);

  // 2. Save Draft on Change
  useEffect(() => {
    if (!isStateLoaded) return; // Prevent overwriting storage with empty initial state

    localStorage.setItem(`erp_cart:${userId}`, JSON.stringify(cart));
    localStorage.setItem(`erp_discount:${userId}`, discount);
    
    if (selectedCustomer) {
      localStorage.setItem(`erp_customer:${userId}`, JSON.stringify(selectedCustomer));
    } else {
      localStorage.removeItem(`erp_customer:${userId}`);
    }
  }, [cart, selectedCustomer, discount, isStateLoaded, userId]);

  // 3. Clear Cart helper
  const clearCart = () => {
    setCart([]);
    setDiscount("");
    setAmountPaid("");
    setSelectedCustomer(null);
    setCustomerQuery("");
    
    // Nuke the local storage drafts
    localStorage.removeItem(`erp_cart:${userId}`);
    localStorage.removeItem(`erp_customer:${userId}`);
    localStorage.removeItem(`erp_discount:${userId}`);
  };
  // ==========================================

  useEffect(() => {
    let barcodeAccumulator = "";
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "SELECT") return;

      if (e.key === "Enter") {
        const matchingItems = catalog.filter((i) => i.barcode === barcodeAccumulator);
        if (matchingItems.length === 0) {
          barcodeAccumulator = "";
          return;
        }
        if (matchingItems.length === 1) {
          addToCart(matchingItems[0]);
          barcodeAccumulator = "";
          return;
        }
        setBatchSelectionItems(matchingItems);
        setShowBatchPopup(true);
        barcodeAccumulator = "";
      } else {
        if (/^[a-zA-Z0-9-]$/.test(e.key)) barcodeAccumulator += e.key;
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [catalog]);

  const loadCatalog = async () => {
    const res = await fetch("/api/items");
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Could not load the product catalogue.");
    return json.data as CatalogItem[];
  };

  useEffect(() => {
    let cancelled = false;

    loadCatalog()
      .then((items) => {
        if (cancelled) return;
        setCatalog(items);
        setCatalogError(null);
      })
      .catch((err: Error) => {
        if (!cancelled) setCatalogError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoadingCatalog(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (customerQuery.length <= 1) {
      setCustomerResults([]);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/customers?search=${encodeURIComponent(customerQuery)}&limit=10`, {
        signal: controller.signal,
      })
        .then((res) => res.json())
        .then((json) => {
          if (controller.signal.aborted || !json.success) return;
          setCustomerResults(json.data.customers);
          setMatchedQuery(customerQuery);
        })
        .catch(() => {
          /* aborted or offline — leave the previous results in place */
        });
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [customerQuery]);

  // One serial slot per unit — grows and shrinks with the quantity, keeping
  // whatever the cashier has already typed.
  const resizeSerials = (
    serials: string[] | undefined,
    quantity: number
  ): string[] => {
    const target = Math.max(0, Math.round(quantity));
    const next = [...(serials || [])];
    while (next.length < target) next.push("");
    return next.slice(0, target);
  };

  const addToCart = (item: CatalogItem) => {
    const price = parseFloat(item.sellingPrice);
    const buyingPrice = parseFloat(item.buyingPrice);
    const cartKey = `${item.id}-${item.batchId || 'legacy'}`;

    setCart((prev) => {
      const existing = prev.find((cartItem) => cartItem.cartKey === cartKey && !cartItem.isReturn);
      if (existing) {
        if (existing.quantity >= item.stockQty) return prev;
        return prev.map((cartItem) =>
          cartItem.cartKey === cartKey && !cartItem.isReturn
            ? {
                ...cartItem,
                quantity: cartItem.quantity + 1,
                serials: resizeSerials(cartItem.serials, cartItem.quantity + 1),
              }
            : cartItem
        );
      }

      // A warranty is only on offer when the supplier backed this batch.
      const supplierWarrantyMonths =
        item.warrantyEligible && item.warrantyMonths ? item.warrantyMonths : null;

      return [
        ...prev,
        {
          cartKey,
          batchId: item.batchId,
          id: item.id,
          name: item.name,
          price,
          buyingPrice,
          quantity: 1,
          maxStock: item.stockQty,
          supplierWarrantyMonths,
          // Default to passing the supplier's term straight through.
          warrantyMonths: supplierWarrantyMonths,
          requiresSerial: Boolean(supplierWarrantyMonths && item.requiresSerial),
          serials: supplierWarrantyMonths ? [""] : [],
        },
      ];
    });
  };

  const updateQuantity = (cartKey: string, delta: number) => {
    if (delta < 0) {
      setCart((prev) => prev.map((item) => {
        if (item.cartKey === cartKey) {
          const newQty = item.quantity - 1;
          if (newQty <= 0) return null;
          return {
            ...item,
            quantity: newQty,
            serials: resizeSerials(item.serials, newQty),
          };
        }
        return item;
      }).filter(Boolean) as CartItem[]);
      return;
    }

    setCart((prev) => {
      const currentItem = prev.find((item) => item.cartKey === cartKey);
      if (!currentItem || currentItem.isReturn) return prev; 

      if (currentItem.quantity < currentItem.maxStock) {
        return prev.map((item) =>
          item.cartKey === cartKey
            ? {
                ...item,
                quantity: item.quantity + 1,
                serials: resizeSerials(item.serials, item.quantity + 1),
              }
            : item
        );
      }

      const nextBatch = catalog.find((catalogItem) => catalogItem.id === currentItem.id && catalogItem.batchId !== currentItem.batchId);
      if (!nextBatch) return prev;

      const existingNext = prev.find((item) => item.batchId === nextBatch.batchId);
      if (existingNext) {
        if (existingNext.quantity >= existingNext.maxStock) return prev;
        return prev.map((item) => item.batchId === nextBatch.batchId ? { ...item, quantity: item.quantity + 1 } : item);
      }

      return [
        ...prev,
        {
          cartKey: `${nextBatch.id}-${nextBatch.batchId || 'legacy'}`,
          batchId: nextBatch.batchId,
          id: nextBatch.id,
          name: nextBatch.name,
          price: parseFloat(nextBatch.sellingPrice),
          buyingPrice: parseFloat(nextBatch.buyingPrice),
          quantity: 1,
          maxStock: nextBatch.stockQty,
        },
      ];
    });
  };

  const removeFromCart = (cartKey: string) => {
    setCart((prev) => prev.filter((item) => item.cartKey !== cartKey));
  };

  // FINANCIAL MATH
  const subtotal = cart.reduce((sum, item) => sum + (item.overridePrice ?? item.price) * item.quantity, 0);
  const numDiscount = parseFloat(discount) || 0;
  const finalTotal = Number((subtotal - numDiscount).toFixed(2));

  const belowCostItems = cart.filter(item => !item.isReturn && (item.overridePrice ?? item.price) < item.buyingPrice);
  const hasBelowCostItem = belowCostItems.length > 0;

  const totalSales = cart.filter(i => !i.isReturn).reduce((sum, item) => sum + (item.overridePrice ?? item.price) * item.quantity, 0);
  const totalCost = cart.filter(i => !i.isReturn).reduce((sum, item) => sum + item.buyingPrice * item.quantity, 0);
  const grossProfit = totalSales - totalCost - numDiscount;
  const marginPercent = totalSales > 0 ? ((grossProfit / totalSales) * 100).toFixed(1) : "0.0";

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuickAddLoading(true);
    setQuickAddError("");
    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newCusName, nic: newCusNic, phone: newCusPhone }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not add the customer.");
      setSelectedCustomer(data.data);
      setCustomerQuery("");
      setIsQuickAddOpen(false);
      setNewCusName(""); setNewCusNic(""); setNewCusPhone("");
    } catch (err: any) {
      setQuickAddError(err.message);
    } finally {
      setQuickAddLoading(false);
    }
  };

  const handleCheckout = async () => {
    if (cart.length === 0 || hasBelowCostItem) return;

    const finalAmountPaid = amountPaid !== "" ? parseFloat(amountPaid) : finalTotal;

    if (finalTotal > 0 && finalAmountPaid < finalTotal && !selectedCustomer) {
      setMessage({ type: "error", text: "You must link a Customer to log unpaid debt." });
      return;
    }

    setIsProcessing(true);
    setMessage(null);

    // Snapshot the cart: it is cleared on success but still needed for the receipt.
    const soldItems = cart.map((item) => ({
      ...item,
      price: item.overridePrice ?? item.price,
    }));

    try {
      const res = await fetch("/api/bills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // Only the facts. The server derives every monetary total itself, so
          // sending subtotal/totalAmount here would be ignored anyway.
          items: cart.map((item) =>
            item.isReturn
              ? {
                  isReturn: true,
                  id: item.id,
                  originalBillItemId: item.originalBillItemId,
                  warrantyIds: item.warrantyIds,
                  quantity: item.quantity,
                  price: item.overridePrice ?? item.price,
                }
              : {
                  id: item.id,
                  batchId: item.batchId,
                  quantity: item.quantity,
                  price: item.overridePrice ?? item.price,
                  // Blank slots are dropped; the server treats a missing serial
                  // as "not recorded" rather than an error.
                  serials: (item.serials ?? []).map((v) => v.trim()).filter(Boolean),
                  warrantyMonths: item.warrantyMonths ?? 0,
                }
          ),
          customerId: selectedCustomer?.id || undefined,
          discount: numDiscount,
          amountPaid: finalAmountPaid,
        }),
      });

      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error || "The sale could not be completed.");
      }

      const bill = payload.data;

      setLastInvoice({
        billNumber: bill.billNumber,
        items: soldItems,
        // Show what the server actually recorded, not what the browser computed.
        subtotal: Number(bill.subtotal),
        discount: Number(bill.discount),
        totalAmount: Number(bill.totalAmount),
        amountPaid: Number(bill.amountPaid),
        date: new Date().toLocaleString(),
        warranties: bill.warranties ?? [],
      });

      setMessage({
        type: "success",
        text: `Transaction completed. Invoice: ${bill.billNumber}`,
      });

      clearCart();

      try {
        setCatalog(await loadCatalog());
      } catch {
        setCatalogError("Sale saved, but the catalogue could not be refreshed.");
      }

      setTimeout(() => window.print(), 300);
    } catch (err) {
      setMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to process the sale.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleReturnFetch = async () => {
    if (!returnInvoiceNumber.trim()) {
      setReturnError("Please enter an invoice number");
      return;
    }
    setReturnUnits({});
    setReturnLoading(true);
    setReturnError(null);
    setFetchedBill(null);
    setReturnQuantities({});
    try {
      const res = await fetch(`/api/bills/return?billNumber=${returnInvoiceNumber}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      
      setFetchedBill(data.data);
      const quantities: { [key: string]: number } = {};
      data.data.billItems.forEach((item: any) => { quantities[item.id] = 0; });
      setReturnQuantities(quantities);
    } catch (err: any) {
      setReturnError(err.message);
    } finally {
      setReturnLoading(false);
    }
  };

  const handleProcessReturn = () => {
    if (!fetchedBill) return;

    const itemsToReturn = fetchedBill.billItems
      .filter((item: any) => returnQuantities[item.id] > 0)
      .map((item: any) => ({
        cartKey: `return-${item.id}-${Date.now()}`,
        batchId: null,
        id: item.itemId,
        name: `(RETURN) ${item.item?.name}`,
        price: returnCredit(item.lineCents, item.quantity, item.returnedQty, returnQuantities[item.id], item.refundedAmount) / returnQuantities[item.id],
        warrantyIds: returnUnits[item.id],
        buyingPrice: parseFloat(item.item?.buyingPrice || 0),
        quantity: -returnQuantities[item.id], 
        maxStock: item.quantity, 
        isReturn: true,
        originalBillId: fetchedBill.id,
        originalBillItemId: item.id, 
      }));

    if (itemsToReturn.length === 0) {
      setReturnError("Select at least one item to return");
      return;
    }

    for (const item of fetchedBill.billItems) {
      const qty = returnQuantities[item.id];
      if (qty && item.warranties.length && qty < item.availableToReturn && (returnUnits[item.id]?.length ?? 0) !== qty) {
        setReturnError("Select each unit being returned.");
        return;
      }
    }
    setCart([...cart, ...itemsToReturn]);
    setIsReturnModalOpen(false);
    setReturnInvoiceNumber("");
    setFetchedBill(null);
    setReturnQuantities({});
  };

  const filteredCatalog = catalog.filter(item =>
    item.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
    item.barcode.includes(searchTerm)
  );

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 h-[calc(100vh-8rem)] print:hidden p-4 relative z-0">

        <div className="lg:col-span-2 flex flex-col space-y-4">
          <div className="flex items-center gap-4 rounded-xl border bg-white p-3 shadow-sm">
            <Search className="h-5 w-5 text-gray-400" />
            <input type="text" placeholder="Search by name or scan barcode..." value={searchTerm} onChange={(e) => setSearchBase(e.target.value)} className="flex-1 outline-none text-sm" />
            <div className="flex items-center gap-2 text-xs font-medium text-blue-600 bg-blue-50 px-2 py-1 rounded-md">
              <Barcode className="h-3 w-3" /> Scanner Ready
            </div>
          </div>
          <div className="flex-1 rounded-xl border bg-white p-4 shadow-sm overflow-y-auto">
            <h3 className="font-bold text-gray-700 mb-4">Product Catalog</h3>
            {loadingCatalog ? (
              <Loader2 className="animate-spin mx-auto mt-10" />
            ) : catalogError ? (
              <div className="mt-10 text-center">
                <p className="text-sm font-medium text-destructive">{catalogError}</p>
                <button
                  onClick={() => {
                    setLoadingCatalog(true);
                    loadCatalog()
                      .then((items) => {
                        setCatalog(items);
                        setCatalogError(null);
                      })
                      .catch((err: Error) => setCatalogError(err.message))
                      .finally(() => setLoadingCatalog(false));
                  }}
                  className="mt-3 rounded-md border border-input px-4 py-1.5 text-sm hover:bg-muted"
                >
                  Try again
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                {filteredCatalog.map((item) => (
                  <button
                    key={`${item.id}-${item.batchId || 'legacy'}`}
                    onClick={() => {
                      const sameBarcodeItems = catalog.filter((catalogItem) => catalogItem.barcode === item.barcode);
                      if (sameBarcodeItems.length > 1) {
                        setBatchSelectionItems(sameBarcodeItems);
                        setShowBatchPopup(true);
                        return;
                      }
                      addToCart(item);
                    }}
                    className="p-4 rounded-lg border hover:border-blue-500 hover:bg-blue-50 transition-all text-left"
                  >
                    <p className="font-bold text-sm truncate">{item.name}</p>
                    <p className="text-xs text-gray-500">Stock: {item.stockQty}</p>
                    <p className="text-sm font-black text-blue-600 mt-2">Rs. {parseFloat(item.sellingPrice).toFixed(2)}</p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card shadow-sm flex flex-col relative z-10">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShoppingCart className="h-5 w-5 text-primary" />
              <h2 className="font-bold text-lg text-foreground">Current Bill</h2>
            </div>
            
            <div className="flex items-center gap-3">
              {cart.length > 0 && (
                <button onClick={clearCart} className="text-xs text-destructive hover:underline font-medium">
                  Clear Cart
                </button>
              )}
              {cart.length > 0 && !cart.every(i => i.isReturn) && (
                <div className={`flex items-center gap-1 text-xs font-bold px-2 py-1 rounded-full ${
                  hasBelowCostItem ? "bg-red-100 text-red-700" :
                  parseFloat(marginPercent) < 10 ? "bg-yellow-100 text-yellow-700" : "bg-green-100 text-green-700"
                }`}>
                  <TrendingUp className="h-3 w-3" />
                  {marginPercent}% margin
                </div>
              )}
            </div>

          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {cart.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-muted-foreground">
                <ShoppingCart className="h-10 w-10 mb-2 opacity-20" />
                <p className="text-sm">Cart is empty</p>
              </div>
            ) : (
              cart.map((item) => {
                const effectivePrice = item.overridePrice ?? item.price;
                const isBelowCost = !item.isReturn && effectivePrice < item.buyingPrice;
                const itemMargin = ((effectivePrice - item.buyingPrice) / item.buyingPrice * 100).toFixed(0);

                return (
                <div key={item.cartKey} className={`p-2 rounded-lg border transition-colors ${isBelowCost ? "border-red-300 bg-red-50" : item.isReturn ? "border-orange-300 bg-orange-50" : "border-transparent"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm font-medium truncate ${item.isReturn ? "text-orange-800" : "text-foreground"}`}>{item.name}</p>

                        {!item.isReturn && editingPriceId === item.id ? (
                          <div className="mt-1">
                            <select
                              value={item.price}
                              onChange={(e) => {
                                const selectedPrice = Number(e.target.value);
                                setCart((prev) => prev.map((cartItem) => cartItem.cartKey === item.cartKey ? { ...cartItem, price: selectedPrice } : cartItem));
                                setEditingPriceId(null);
                              }}
                              className="text-xs border rounded px-2 py-1"
                            >
                              {catalog.filter((catalogItem) => catalogItem.id === item.id).map((batchItem) => (
                                  <option key={`${batchItem.id}-${batchItem.batchId || 'legacy'}`} value={batchItem.sellingPrice}>
                                    Rs. {parseFloat(batchItem.sellingPrice).toFixed(2)} ({batchItem.stockQty} pcs)
                                  </option>
                              ))}
                            </select>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2 mt-1 flex-wrap">
                            <span className="text-xs font-bold text-muted-foreground">Rs. {effectivePrice.toFixed(2)} ea</span>
                            {!item.isReturn && (
                              <button onClick={() => setEditingPriceId(item.id)} className="text-[10px] px-2 py-0.5 rounded bg-blue-100 text-blue-700 hover:bg-blue-200">Edit</button>
                            )}
                            {!item.isReturn && (
                              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${isBelowCost ? "bg-red-200 text-red-800" : "bg-green-100 text-green-700"}`}>
                                {isBelowCost ? `LOSS` : `+${itemMargin}%`}
                              </span>
                            )}
                          </div>
                        )}

                        {isBelowCost && <p className="text-[10px] text-red-600 font-bold mt-0.5">Cost: Rs. {item.buyingPrice.toFixed(2)} — you are selling at a loss!</p>}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.isReturn ? (
                          <span className="px-3 py-1 text-xs font-bold text-orange-700 bg-orange-200 rounded-md">
                            QTY: {Math.abs(item.quantity)}
                          </span>
                        ) : (
                          <div className="flex items-center border border-border rounded-md bg-background">
                            <button onClick={() => updateQuantity(item.cartKey, -1)} className="p-1 hover:bg-muted text-muted-foreground"><Minus className="h-3 w-3" /></button>
                            
                            <input 
                              type="number" 
                              step="any"
                              min="0"
                              value={item.quantity.toString()}
                              max={item.maxStock}
                              onChange={(e) => {
                                const parsed = parseFloat(e.target.value);
                                if (isNaN(parsed) || parsed <= 0) return;
                                // Clamp to what this batch actually holds. The
                                // +/- buttons already did this; typing did not,
                                // so an over-quantity only failed at checkout.
                                const newQty = Math.min(parsed, item.maxStock);
                                if (newQty < parsed) {
                                  setMessage({
                                    type: "error",
                                    text: `Only ${item.maxStock} of ${item.name} available at this price.`,
                                  });
                                }
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.cartKey === item.cartKey
                                      ? {
                                          ...c,
                                          quantity: newQty,
                                          serials: resizeSerials(c.serials, newQty),
                                        }
                                      : c
                                  )
                                );
                              }}
                              className="w-16 text-center text-sm font-medium bg-transparent border-none focus:ring-0 px-1" 
                            />

                            <button onClick={() => updateQuantity(item.cartKey, 1)} className="p-1 hover:bg-muted text-muted-foreground"><Plus className="h-3 w-3" /></button>
                          </div>
                        )}
                        <span className={`text-xs font-bold w-20 text-right ${item.isReturn ? "text-orange-700" : "text-foreground"}`}>
                          Rs. {(effectivePrice * item.quantity).toFixed(2)}
                        </span>
                        <button onClick={() => removeFromCart(item.cartKey)} className="text-destructive hover:opacity-70"><Trash2 className="h-4 w-4" /></button>
                      </div>
                    </div>

                    {/* Warranty — only offered when the supplier backed this
                        batch, so uncovered stock shows nothing at all. */}
                    {!item.isReturn && item.supplierWarrantyMonths ? (
                      <div className="mt-2 rounded-md border border-emerald-200 bg-emerald-50 p-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-medium text-emerald-800">
                            Supplier gave {item.supplierWarrantyMonths} mo
                          </span>
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min="0"
                              step="1"
                              aria-label={`Warranty months for ${item.name}`}
                              value={item.warrantyMonths ?? ""}
                              onChange={(e) => {
                                const months =
                                  e.target.value === "" ? null : Number(e.target.value);
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.cartKey === item.cartKey
                                      ? { ...c, warrantyMonths: months }
                                      : c
                                  )
                                );
                              }}
                              className="w-14 text-xs text-center border border-emerald-300 rounded px-1 py-0.5 bg-white"
                            />
                            <span className="text-[11px] text-emerald-800">
                              mo to customer
                            </span>
                          </div>
                        </div>

                        {!item.warrantyMonths ? (
                          <p className="text-[10px] text-emerald-700 mt-1">
                            Set to 0 — no warranty will be issued for this item.
                          </p>
                        ) : item.requiresSerial ? (
                          <div className="mt-2 space-y-1">
                            <p className="text-[10px] font-medium text-emerald-800">
                              Serial number per unit (scan or type — can be filled in later)
                            </p>
                            {(item.serials || []).map((serial, index) => (
                              <input
                                key={index}
                                type="text"
                                value={serial}
                                aria-label={`Serial for unit ${index + 1} of ${item.name}`}
                                onChange={(e) => {
                                  const value = e.target.value;
                                  setCart((prev) =>
                                    prev.map((c) => {
                                      if (c.cartKey !== item.cartKey) return c;
                                      const serials = [...(c.serials || [])];
                                      serials[index] = value;
                                      return { ...c, serials };
                                    })
                                  );
                                }}
                                placeholder={`Unit ${index + 1} serial`}
                                className="w-full text-xs border border-emerald-300 rounded px-2 py-1 bg-white font-mono"
                              />
                            ))}
                          </div>
                        ) : null}

                        {item.warrantyMonths &&
                        item.warrantyMonths > item.supplierWarrantyMonths ? (
                          <p className="text-[10px] text-orange-700 font-bold mt-1">
                            Longer than the supplier gave — the shop covers the extra{" "}
                            {item.warrantyMonths - item.supplierWarrantyMonths} months.
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>

          <div className="p-4 border-t border-border bg-muted/30 space-y-4">
            {hasBelowCostItem && (
              <div className="p-3 bg-red-600 text-white rounded-lg flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-bold uppercase">Loss Alert — Checkout Blocked</p>
                  <p className="text-[10px] mt-0.5 opacity-90">Please fix below cost items.</p>
                </div>
              </div>
            )}

            <div className="space-y-1.5 relative">
              <div className="flex justify-between items-center">
                <label className="text-xs font-medium text-muted-foreground flex items-center gap-1">
                  <UserCircle className="h-3 w-3" /> Link Customer
                </label>
                {selectedCustomer && (
                  <button onClick={() => setSelectedCustomer(null)} className="text-xs text-destructive hover:underline">Remove Link</button>
                )}
              </div>
              {selectedCustomer ? (
                <div className="w-full rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm flex justify-between items-center">
                  <div>
                    <p className="font-bold text-blue-800">{selectedCustomer.name}</p>
                  </div>
                  <CheckCircle2 className="h-5 w-5 text-blue-500" />
                </div>
              ) : (
                <div className="relative">
                  <Search className="h-4 w-4 absolute left-3 top-2.5 text-muted-foreground" />
                  <input type="text" placeholder="Search Name or NIC" value={customerQuery} onChange={(e) => { setCustomerQuery(e.target.value); setIsDropdownOpen(true); }} className="w-full rounded-md border border-input bg-background pl-9 pr-3 py-2 text-sm focus:ring-2 focus:ring-primary" />
                  {isDropdownOpen && customerQuery.length > 1 && matchedQuery === customerQuery && (
                    <div className="absolute z-50 w-full mt-1 bg-white border border-border rounded-md shadow-xl max-h-48 overflow-y-auto">
                      {customerResults.length > 0 ? (
                        customerResults.map((c) => (
                          <button key={c.id} onClick={() => { setSelectedCustomer(c); setIsDropdownOpen(false); setCustomerQuery(""); }} className="w-full text-left px-4 py-2 text-sm hover:bg-muted border-b border-border">
                            <p className="font-bold text-foreground">{c.name}</p>
                          </button>
                        ))
                      ) : (
                        <div className="p-3 text-center">
                          <button onClick={() => { setIsDropdownOpen(false); setIsQuickAddOpen(true); setNewCusName(customerQuery); }} className="text-sm bg-primary text-primary-foreground px-3 py-1.5 rounded-md font-medium w-full">Add &quot;{customerQuery}&quot;</button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">Subtotal</label>
                <div className={`px-3 py-2 text-sm bg-background border border-border rounded-md font-medium ${subtotal < 0 ? 'text-orange-600' : 'text-foreground'}`}>
                  Rs. {subtotal.toFixed(2)}
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-blue-600">Special Discount</label>
                <input type="number" min="0" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="Rs. 0.00" className="w-full rounded-md border border-blue-200 bg-blue-50/50 px-3 py-2 text-sm font-medium" />
              </div>
            </div>

            <div className="flex justify-between items-center text-lg font-bold border-t border-border pt-4">
              <span className="text-foreground">{finalTotal < 0 ? "Refund Due" : "Total to Pay"}</span>
              <span className={finalTotal < 0 ? "text-orange-600" : "text-primary"}>
                Rs. {Math.abs(finalTotal).toFixed(2)}
              </span>
            </div>

            {finalTotal > 0 ? (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">Cash Received</label>
                <input
                  type="number" min="0" value={amountPaid} onChange={(e) => setAmountPaid(e.target.value)} placeholder={`Rs. ${finalTotal.toFixed(2)}`}
                  className={`w-full rounded-md border px-3 py-3 text-base font-medium ${amountPaid && parseFloat(amountPaid) < finalTotal ? "border-orange-500 bg-orange-50/50" : "border-input bg-background"}`}
                />
              </div>
            ) : finalTotal < 0 ? (
              <div className="p-3 bg-orange-100 border border-orange-300 rounded-lg flex items-center justify-between">
                <span className="text-sm font-bold text-orange-800">Please Hand Cash to Customer:</span>
                <span className="text-sm font-black text-orange-900">Rs. {Math.abs(finalTotal).toFixed(2)}</span>
              </div>
            ) : null}

            {message && (
              <div className={`p-3 rounded-md text-sm font-medium ${message.type === "success" ? "bg-green-500/15 text-green-600" : "bg-destructive/15 text-destructive"}`}>
                {message.text}
              </div>
            )}

            {role !== "CASHIER" && (
              <button onClick={() => { setIsReturnModalOpen(true); setReturnInvoiceNumber(""); setFetchedBill(null); setReturnQuantities({}); }} className="w-full py-2 rounded-lg font-semibold bg-amber-600 text-white hover:bg-amber-700 text-sm">
                Process Customer Return
              </button>
            )}

            <button onClick={handleCheckout} disabled={cart.length === 0 || isProcessing || hasBelowCostItem} className="w-full py-3 rounded-lg font-bold bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
              {isProcessing ? "Processing..." : "Checkout & Print"}
            </button>
          </div>
        </div>
      </div>

      {/* Quick-add customer.
          The state, handler and the "Add ..." trigger all existed, but this
          modal was never rendered — so the button silently did nothing. */}
      {isQuickAddOpen && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Add customer"
        >
          <form
            onSubmit={handleQuickAdd}
            className="bg-background w-full max-w-md rounded-xl shadow-xl border border-border"
          >
            <div className="flex items-center justify-between p-4 border-b border-border">
              <h2 className="text-lg font-bold text-foreground">Add customer</h2>
              <button
                type="button"
                onClick={() => {
                  setIsQuickAddOpen(false);
                  setQuickAddError("");
                }}
                className="text-muted-foreground hover:bg-muted p-1 rounded-full"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              {quickAddError && (
                <div className="rounded-md bg-destructive/15 p-3 text-sm font-medium text-destructive">
                  {quickAddError}
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="qa-name" className="text-xs font-medium text-muted-foreground">
                  Name
                </label>
                <input
                  id="qa-name"
                  required
                  autoFocus
                  value={newCusName}
                  onChange={(e) => setNewCusName(e.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="qa-phone" className="text-xs font-medium text-muted-foreground">
                  Phone
                </label>
                <input
                  id="qa-phone"
                  required
                  value={newCusPhone}
                  onChange={(e) => setNewCusPhone(e.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="qa-nic" className="text-xs font-medium text-muted-foreground">
                  NIC (recommended for credit)
                </label>
                <input
                  id="qa-nic"
                  value={newCusNic}
                  onChange={(e) => setNewCusNic(e.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 p-4 border-t border-border">
              <button
                type="button"
                onClick={() => {
                  setIsQuickAddOpen(false);
                  setQuickAddError("");
                }}
                className="px-4 py-2 border border-input rounded-md text-sm hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={quickAddLoading}
                className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm font-bold disabled:opacity-50 flex items-center gap-2"
              >
                {quickAddLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                {quickAddLoading ? "Saving..." : "Add & link"}
              </button>
            </div>
          </form>
        </div>
      )}

      {showBatchPopup && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center">
          <div className="bg-white border shadow-2xl rounded-xl p-4 w-[320px]">
            <h2 className="text-sm font-bold text-gray-800 mb-4">Select Batch Price</h2>
            <div className="space-y-2">
              {batchSelectionItems.map((item) => (
                <button key={`${item.id}-${item.batchId || 'legacy'}`} onClick={() => { addToCart(item); setShowBatchPopup(false); }} className="w-full rounded-lg border px-3 py-3 hover:bg-blue-50 text-left flex justify-between items-center">
                  <div>
                    <p className="font-bold text-blue-600">Rs. {parseFloat(item.sellingPrice).toFixed(2)}</p>
                    <p className="text-xs text-gray-500">Stock: {item.stockQty}</p>
                  </div>
                  <div className="text-[10px] bg-blue-100 text-blue-700 px-2 py-1 rounded-full">Select</div>
                </button>
              ))}
            </div>
            <button onClick={() => setShowBatchPopup(false)} className="mt-3 w-full text-xs border rounded-lg py-2">Cancel</button>
          </div>
        </div>
      )}

      {isReturnModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-background w-full max-w-2xl rounded-xl shadow-xl overflow-hidden border border-border">
            <div className="flex items-center justify-between p-4 border-b border-border">
              <h2 className="text-lg font-bold text-amber-600">Fetch Invoice for Return</h2>
              <button onClick={() => setIsReturnModalOpen(false)} className="text-muted-foreground hover:bg-muted p-1 rounded-full"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
              {!fetchedBill ? (
                <>
                  <div className="flex gap-2">
                    <input type="text" placeholder="e.g., INV-001" value={returnInvoiceNumber} onChange={(e) => { setReturnInvoiceNumber(e.target.value); setReturnError(null); }} className="flex-1 border rounded-md px-3 py-2 text-sm" />
                    <button onClick={handleReturnFetch} disabled={returnLoading} className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm font-bold disabled:opacity-50">Fetch</button>
                  </div>
                  {returnError && <div className="text-sm text-destructive bg-destructive/15 p-3 rounded-md">{returnError}</div>}
                </>
              ) : (
                <>
                  <div className="bg-muted p-3 rounded-md">
                    <p className="text-sm font-medium">Invoice: <span className="font-bold text-primary">{fetchedBill.billNumber}</span></p>
                  </div>
                  <div className="space-y-3">
                    <h3 className="text-sm font-bold">Select Items to Return</h3>
                    {fetchedBill.billItems.map((item: any) => {
                      const availableToReturn = item.availableToReturn;
                      return (
                        <div key={item.id} className="flex items-center justify-between p-3 border rounded-md">
                          <div className="flex-1">
                            <p className="text-sm font-medium">{item.item?.name}</p>
                            <p className="text-xs text-muted-foreground">Bought at Rs. {parseFloat(item.unitPrice).toFixed(2)}</p>
                          </div>
                          {returnQuantities[item.id] > 0 && returnQuantities[item.id] < availableToReturn &&
                            item.warranties.map((w: { id: string; serialNumber: string | null; warrantyNumber: string }) => (
                              <label key={w.id} className="text-xs">
                                <input type="checkbox" checked={(returnUnits[item.id] ?? []).includes(w.id)}
                                  onChange={e => {
                                    const selected = returnUnits[item.id] ?? [];
                                    setReturnUnits({ ...returnUnits, [item.id]: e.target.checked ? [...selected, w.id] : selected.filter(id => id !== w.id) });
                                  }} /> {w.serialNumber ?? w.warrantyNumber}
                              </label>
                            ))}
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              step="any"
                              min="0"
                              max={availableToReturn}
                              value={returnQuantities[item.id] || 0}
                              onChange={(e) => {
                                setReturnQuantities({
                                  ...returnQuantities,
                                  [item.id]: Math.min(Math.max(0, parseFloat(e.target.value) || 0), availableToReturn)
                                });
                              }}
                              className="w-16 border rounded-md px-2 py-1 text-sm text-center focus:ring-2 focus:ring-amber-500"
                            />
                            <span className="text-xs text-muted-foreground">/ {availableToReturn}</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </>
              )}
            </div>
            <div className="flex justify-end gap-2 p-4 border-t border-border">
              {fetchedBill && (
                <button
                  onClick={handleProcessReturn}
                  disabled={returnLoading || Object.values(returnQuantities).every(v => v === 0)}
                  className="px-4 py-2 bg-amber-600 text-white rounded-md text-sm font-bold disabled:opacity-50"
                >
                  Add Selected Returns to Cart
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Handle negative values gracefully in the printed receipt */}
      {lastInvoice && (
        <div className="hidden print:block font-mono text-black bg-white w-[80mm] p-4 text-sm leading-tight fixed top-0 left-0 z-[9999]">
          <div className="text-center mb-4">
            <h1 className="font-bold text-xl">HARDWARE ERP</h1>

          </div>
          <div className="border-b border-dashed border-black pb-2 mb-2">
            <p>Invoice: {lastInvoice.billNumber}</p>
            <p>Date: {lastInvoice.date}</p>
          </div>
          <table className="w-full mb-2 text-left">
            <thead>
              <tr className="border-b border-dashed border-black">
                <th className="font-normal w-1/2 pb-1">Item</th>
                <th className="font-normal w-1/4 pb-1 text-center">Qty</th>
                <th className="font-normal w-1/4 pb-1 text-right">Unit price</th>
                <th className="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {lastInvoice.items.map((item) => (
                <tr key={item.id}>
                  <td className="pt-1">{item.name.substring(0, 14)}</td>
                  <td className="pt-1 text-center">{item.quantity}</td>
                  <td className="pt-1 text-right">{item.price.toFixed(2)}</td>
                  <td className="pt-1 text-right">{(item.price * item.quantity).toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {lastInvoice.warranties.length > 0 && (
            <div className="border-t border-dashed border-black pt-2 mb-2 text-left">
              <p className="font-bold">WARRANTY</p>
              {lastInvoice.warranties.map((w) => (
                <div key={w.warrantyNumber} className="mb-1">
                  <p>{w.itemName.substring(0, 20)}</p>
                  <p>
                    {w.warrantyNumber} · {w.months} mo
                  </p>
                  {w.serialNumber && <p>S/N: {w.serialNumber}</p>}
                  <p>Until {new Date(w.endDate).toLocaleDateString()}</p>
                </div>
              ))}
              <p className="text-[10px]">Keep this receipt for any claim.</p>
            </div>
          )}

          <div className="border-t border-dashed border-black pt-2 mb-6 text-right">
            <p>SUBTOTAL: Rs. {lastInvoice.subtotal.toFixed(2)}</p>
            {lastInvoice.discount > 0 && <p className="text-xs uppercase">DISCOUNT: - Rs. {lastInvoice.discount.toFixed(2)}</p>}
            <p className="font-bold text-base mt-1">TOTAL: Rs. {lastInvoice.totalAmount.toFixed(2)}</p>
            
            {/* Display Refund/Payment appropriately based on math */}
            {lastInvoice.totalAmount < 0 ? (
               <p className="font-bold border-t border-dashed border-black mt-1 pt-1">
                 REFUND GIVEN: Rs. {Math.abs(lastInvoice.totalAmount).toFixed(2)}
               </p>
            ) : (
               <>
                 <p className="mt-1 text-xs">PAID (CASH): Rs. {lastInvoice.amountPaid.toFixed(2)}</p>
                 {lastInvoice.amountPaid < lastInvoice.totalAmount ? (
                   <p className="font-bold border-t border-dashed border-black mt-1 pt-1">
                     DUE (DEBT): Rs. {(lastInvoice.totalAmount - lastInvoice.amountPaid).toFixed(2)}
                   </p>
                 ) : (
                   <p className="text-xs">CHANGE: Rs. {(lastInvoice.amountPaid - lastInvoice.totalAmount).toFixed(2)}</p>
                 )}
               </>
            )}
          </div>
        </div>
      )}
    </>
  );
}