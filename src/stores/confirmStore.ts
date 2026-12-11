import { create } from "zustand";

export interface ConfirmOptions {
  title: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface ChoiceOption {
  value: string;
  label: string;
  /** Renders with the destructive styling. */
  danger?: boolean;
}

export interface ChoiceOptions {
  title: string;
  message: string;
  detail?: string;
  options: ChoiceOption[];
}

interface ConfirmState extends ConfirmOptions {
  open: boolean;
  resolve: ((value: boolean) => void) | null;
  /** Non-null while the dialog is in multi-choice mode. */
  choices: ChoiceOption[] | null;
  resolveChoice: ((value: string | null) => void) | null;
  requestConfirm: (options: ConfirmOptions) => Promise<boolean>;
  requestChoice: (options: ChoiceOptions) => Promise<string | null>;
  respond: (value: boolean) => void;
  respondChoice: (value: string) => void;
  dismissChoice: () => void;
}

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  open: false,
  title: "",
  message: "",
  detail: "",
  confirmLabel: "Yes",
  cancelLabel: "No",
  resolve: null,
  choices: null,
  resolveChoice: null,

  requestConfirm: (options) => {
    if (get().open) {
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      set({
        open: true,
        title: options.title,
        message: options.message,
        detail: options.detail ?? "",
        confirmLabel: options.confirmLabel ?? "Yes",
        cancelLabel: options.cancelLabel ?? "No",
        resolve,
        choices: null,
        resolveChoice: null,
      });
    });
  },

  requestChoice: (options) => {
    if (get().open) {
      return Promise.resolve(null);
    }

    return new Promise((resolve) => {
      set({
        open: true,
        title: options.title,
        message: options.message,
        detail: options.detail ?? "",
        resolve: null,
        choices: options.options,
        resolveChoice: resolve,
      });
    });
  },

  respond: (value) => {
    const { resolve } = get();
    if (resolve) {
      resolve(value);
    }
    set({ open: false, resolve: null, choices: null, resolveChoice: null });
  },

  respondChoice: (value) => {
    const { resolveChoice } = get();
    if (resolveChoice) {
      resolveChoice(value);
    }
    set({ open: false, resolve: null, choices: null, resolveChoice: null });
  },

  dismissChoice: () => {
    const { resolveChoice } = get();
    if (resolveChoice) {
      resolveChoice(null);
    }
    set({ open: false, resolve: null, choices: null, resolveChoice: null });
  },
}));
