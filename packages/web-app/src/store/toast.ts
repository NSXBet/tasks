import { create } from "zustand";

/** Toasts (inventory 2.1 item 8): 2.6 s, a red variant for errors. */
export interface ToastItem { readonly key: number; readonly text: string; readonly error: boolean }

interface ToastState {
  readonly items: readonly ToastItem[];
  readonly push: (text: string, error?: boolean) => void;
  readonly dismiss: (key: number) => void;
}

export const TOAST_MS = 2600;
let next = 1;

export const useToasts = create<ToastState>((set, get) => ({
  items: [],
  push: (text, error = false) => {
    const key = next++;
    set({ items: [...get().items, { key, text, error }] });
    setTimeout(() => get().dismiss(key), TOAST_MS);
  },
  dismiss: (key) => set({ items: get().items.filter((item) => item.key !== key) }),
}));

export const toast = (text: string, error = false): void => useToasts.getState().push(text, error);
