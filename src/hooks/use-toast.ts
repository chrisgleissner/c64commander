/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import * as React from "react";

import type { ToastActionElement, ToastProps } from "@/components/ui/toast";
import { loadNotificationVisibility } from "@/lib/config/appSettings";
import { staysUntilHandled, waitsWhenCovered } from "@/lib/ui/toastPersistence";

const WAITING_BEHIND_A_NOTICE = 2;
const WAITING_BEHIND_A_TOAST_THAT_STAYS = 1;
const TOAST_REMOVE_DELAY = 1000;

type ToasterToast = ToastProps & {
  id: string;
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastActionElement;
  onToastDismiss?: () => void;
  /** Shown even when notifications are set to errors only: the one answer to an action that could not run. */
  alwaysVisible?: boolean;
};

let count = 0;

function genId() {
  count = (count + 1) % Number.MAX_SAFE_INTEGER;
  return count.toString();
}

type ActionType = {
  ADD_TOAST: "ADD_TOAST";
  UPDATE_TOAST: "UPDATE_TOAST";
  DISMISS_TOAST: "DISMISS_TOAST";
  REMOVE_TOAST: "REMOVE_TOAST";
};

type Action =
  | {
      type: ActionType["ADD_TOAST"];
      toast: ToasterToast;
    }
  | {
      type: ActionType["UPDATE_TOAST"];
      toast: Partial<ToasterToast>;
    }
  | {
      type: ActionType["DISMISS_TOAST"];
      toastId?: ToasterToast["id"];
    }
  | {
      type: ActionType["REMOVE_TOAST"];
      toastId?: ToasterToast["id"];
    };

interface State {
  toasts: ToasterToast[];
}

const toastTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Only the newest toast is drawn. Older errors and toasts with a button wait behind it, errors first:
 * two behind a toast that closes by itself, and one behind an error.
 * A notice without a button that a newer toast covers is dropped.
 */
const limitToasts = (toasts: ToasterToast[]) => {
  const [newest, ...older] = toasts.filter((toast) => toast.open !== false);
  if (!newest) return [];
  const waiting = older.filter(waitsWhenCovered);
  const errorsFirst = [
    ...waiting.filter((toast) => toast.variant === "destructive"),
    ...waiting.filter((toast) => toast.variant !== "destructive"),
  ];
  const room = staysUntilHandled(newest) ? WAITING_BEHIND_A_TOAST_THAT_STAYS : WAITING_BEHIND_A_NOTICE;
  return [newest, ...errorsFirst.slice(0, room)];
};

const addToRemoveQueue = (toastId: string) => {
  if (toastTimeouts.has(toastId)) {
    return;
  }

  const timeout = setTimeout(() => {
    toastTimeouts.delete(toastId);
    dispatch({
      type: "REMOVE_TOAST",
      toastId: toastId,
    });
  }, TOAST_REMOVE_DELAY);

  toastTimeouts.set(toastId, timeout);
};

export const reducer = (state: State, action: Action): State => {
  switch (action.type) {
    case "ADD_TOAST": {
      const next = limitToasts([action.toast, ...state.toasts]);
      // A toast dropped straight from state by limitToasts must still run its dismiss side effect:
      // uiErrors' onToastDismiss deletes the dedup entry that suppresses repeat toasts for the same
      // error. Without it the error could never toast again. See HARD9-055.
      const keptIds = new Set(next.map((toast) => toast.id));
      state.toasts.forEach((toast) => {
        if (toast.open !== false && !keptIds.has(toast.id)) {
          toast.onToastDismiss?.();
        }
      });
      return {
        ...state,
        toasts: next,
      };
    }

    case "UPDATE_TOAST":
      return {
        ...state,
        toasts: state.toasts.map((t) => (t.id === action.toast.id ? { ...t, ...action.toast } : t)),
      };

    case "DISMISS_TOAST": {
      const { toastId } = action;

      // ! Side effects ! - This could be extracted into a dismissToast() action,
      // but I'll keep it here for simplicity
      if (toastId) {
        const toast = state.toasts.find((toast) => toast.id === toastId);
        if (!toast) {
          return state;
        }
        toast.onToastDismiss?.();
        addToRemoveQueue(toastId);
      } else {
        state.toasts.forEach((toast) => {
          toast.onToastDismiss?.();
          addToRemoveQueue(toast.id);
        });
      }

      return {
        ...state,
        toasts: state.toasts.map((t) =>
          t.id === toastId || toastId === undefined
            ? {
                ...t,
                open: false,
              }
            : t,
        ),
      };
    }
    case "REMOVE_TOAST":
      if (action.toastId === undefined) {
        return {
          ...state,
          toasts: [],
        };
      }
      return {
        ...state,
        toasts: state.toasts.filter((t) => t.id !== action.toastId),
      };
  }
};

const listeners: Array<(state: State) => void> = [];

let memoryState: State = { toasts: [] };

const subscribe = (listener: (state: State) => void) => {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index > -1) {
      listeners.splice(index, 1);
    }
  };
};

const getSnapshot = () => memoryState;

function dispatch(action: Action) {
  memoryState = reducer(memoryState, action);
  listeners.forEach((listener) => {
    listener(memoryState);
  });
}

type Toast = Omit<ToasterToast, "id">;

const noopToastHandle = () => ({ id: "" as const, dismiss: () => {}, update: () => {} });

export const __clearToastStateForTests = () => {
  toastTimeouts.forEach((timeout) => clearTimeout(timeout));
  toastTimeouts.clear();
  memoryState = { toasts: [] };
  count = 0;
  listeners.forEach((listener) => {
    listener(memoryState);
  });
};

function toast({ ...props }: Toast) {
  // Suppress non-error notifications when visibility is set to errors-only.
  if (loadNotificationVisibility() === "errors-only" && props.variant !== "destructive" && !props.alwaysVisible) {
    return noopToastHandle();
  }

  const id = genId();
  const onOpenChange = props.onOpenChange;

  const update = (props: ToasterToast) =>
    dispatch({
      type: "UPDATE_TOAST",
      toast: { ...props, id },
    });
  const dismiss = () => dispatch({ type: "DISMISS_TOAST", toastId: id });

  dispatch({
    type: "ADD_TOAST",
    toast: {
      ...props,
      id,
      open: true,
      onOpenChange: (open) => {
        onOpenChange?.(open);
        if (!open) dismiss();
      },
    },
  });

  return {
    id: id,
    dismiss,
    update,
  };
}

function useToast() {
  const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return {
    ...state,
    toast,
    dismiss: (toastId?: string) => dispatch({ type: "DISMISS_TOAST", toastId }),
  };
}

/** Close every open toast, for a surface that covers the page they were raised over. */
const dismissAllToasts = () => dispatch({ type: "DISMISS_TOAST", toastId: undefined });

export { useToast, toast, dismissAllToasts };
