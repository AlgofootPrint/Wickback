import React, { createContext, useCallback, useContext, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, X, XCircle } from "lucide-react";
import { explorer } from "./config.js";

const ToastContext = createContext(null);

/** Transaction toasts: pending -> success / error, with an explorer link. */
export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const seq = useRef(0);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (toast) => {
      const id = ++seq.current;
      setToasts((t) => [...t.slice(-3), { id, ...toast }]);
      if (toast.kind !== "pending") setTimeout(() => dismiss(id), 7000);
      return id;
    },
    [dismiss],
  );
  const update = useCallback(
    (id, patch) => {
      setToasts((t) => t.map((x) => (x.id === id ? { ...x, ...patch } : x)));
      if (patch.kind && patch.kind !== "pending") setTimeout(() => dismiss(id), 7000);
    },
    [dismiss],
  );
  /** Runs an async transaction with pending/success/error toasts. */
  const track = useCallback(
    async (title, fn, success) => {
      const id = push({ kind: "pending", title, body: "Confirm in your wallet, then wait for Solana…" });
      try {
        const result = await fn();
        const sig = typeof result === "string" ? result : result?.signature;
        update(id, { kind: "success", title: success?.title ?? title, body: success?.body ?? "Confirmed on Solana.", sig });
        return result;
      } catch (e) {
        update(id, { kind: "error", title: `${title} failed`, body: e.friendly ?? e.message });
        throw e;
      }
    },
    [push, update],
  );
  return (
    <ToastContext.Provider value={{ push, update, dismiss, track }}>
      {children}
      <div className="toast-stack" aria-live="polite" aria-relevant="additions text">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
            <span className="mt-0.5 shrink-0">
              {t.kind === "pending" ? (
                <Loader2 size={16} className="animate-spin text-muted" aria-hidden />
              ) : t.kind === "success" ? (
                <CheckCircle2 size={16} className="text-safe" aria-hidden />
              ) : t.kind === "warn" ? (
                <AlertTriangle size={16} className="text-amber" aria-hidden />
              ) : (
                <XCircle size={16} className="text-danger" aria-hidden />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <strong className="block text-[13px] font-semibold">{t.title}</strong>
              {t.body && <span className="mt-0.5 block text-[12px] leading-relaxed text-muted">{t.body}</span>}
              {t.sig && (
                <a className="mt-1 inline-block text-[12px] text-fg underline underline-offset-4" href={explorer("tx", t.sig)} target="_blank" rel="noreferrer">
                  View on Solana Explorer
                </a>
              )}
            </span>
            <button className="shrink-0 rounded p-0.5 text-faint hover:text-fg" onClick={() => dismiss(t.id)} aria-label="Dismiss notification">
              <X size={14} aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
