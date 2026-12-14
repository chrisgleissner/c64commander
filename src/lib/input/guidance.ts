/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Context guidance bar logic (CONFIRMED DECISION 3).
 *
 * The guidance bar is the keypad-first device's single most important
 * discoverability affordance: a fixed, modality-gated strip that names the
 * current scope (breadcrumb) and labels the soft keys / OK / Back for whatever
 * the ring is sitting on. This module is the DOM-aware-but-stateless half:
 *
 *   - {@link classifyFocusKind} / {@link accessibleLabelFor} / {@link hasContextMenu}
 *     read a single element (jsdom-testable) to describe the current ring item.
 *   - {@link resolveGuidanceLabels} is PURE — it turns a plain {@link GuidanceState}
 *     snapshot into the three soft-key labels + breadcrumb, with NO DOM access —
 *     so the label policy ("OK = Open on a group, Edit on a field, …") is unit
 *     tested in isolation.
 *
 * The React component ({@link import("@/components/input/KeypadGuidanceBar")})
 * assembles the {@link GuidanceState} from the controller/engine and renders the
 * result; it never decides label text itself.
 */

import type { InputModality } from "./inputModality";
import { selectorPresence } from "./selectorPresence";
import { READING_STOP_ATTR } from "./discovery";
import { getKeyLabels } from "@/lib/variant/keyLabels";

/** What the current ring item is, for choosing the OK-key label. */
export type FocusKind =
  | "group"
  | "button"
  | "expand"
  | "collapse"
  | "link"
  | "menu"
  | "field"
  | "select"
  | "switch"
  | "slider"
  | "tab"
  | "status"
  | "none";

/** A plain, DOM-free snapshot of the ring the bar needs to choose its labels. */
export interface GuidanceState {
  /** The keypad feature flag — the bar never shows when off (Prime Directive). */
  readonly enabled: boolean;
  /** The bar shows only in `key-navigation`; a pointer/touch hides it instantly. */
  readonly modality: InputModality;
  /** Whether the ring currently has a selected item at all. */
  readonly hasCurrent: boolean;
  /** Classification of the current item (group / control type). */
  readonly currentKind: FocusKind;
  /** The current control's own OK-key verb ({@link CENTER_VERB_ATTR}), which wins over its kind's label. */
  readonly centerVerb?: string | null;
  /** Root→current scope labels, e.g. `["Audio Mixer", "Volume"]`. */
  readonly breadcrumb: readonly string[];
  /** True when the ring is at the top level (no parent scope to ascend to). */
  readonly atRoot: boolean;
  /** True when Back at the top level would send the app to the background rather than return to a page. */
  readonly backLeavesApp: boolean;
  /** True when a text field is engaged for editing (Back disengages it first). */
  readonly fieldEngaged: boolean;
  /** True when a dismissible overlay (Select/dialog/menu) is open and owns keys. */
  readonly layerOpen: boolean;
  /** True when any overlay is on screen, including one the ring has no layer for; Back closes it first. */
  readonly overlayOpen?: boolean;
  /** What Back does on the surface the keys are on, as that surface declares it; wins over the rules below it. */
  readonly backAction?: BackAction | null;
  /** True when Back closes an open notification: one with a close button, and no overlay above it. */
  readonly toastOpen?: boolean;
  /** False on the first route of the session, where Back at the top of a page has no page to return to. */
  readonly previousRoute?: boolean;
  /** True when the current item or scope exposes a context/overflow menu. */
  readonly hasMenu: boolean;
  /** True when the right soft key opens the Quick menu wherever the item has no menu of its own. */
  readonly quickMenu?: boolean;
  /** True when a T9 text field with text has focus, where the right soft key deletes. */
  readonly fieldDeletes: boolean;
  /**
   * True where the `0` Game Mode shortcut currently applies — Home and Play, with a
   * device connected. A shortcut nobody knows about saves nobody anything, and this
   * bar is on screen exactly when the user is driving by keys.
   */
  readonly gameModeShortcut: boolean;
}

/** The resolved labels for the three soft keys + the breadcrumb to render. */
export interface GuidanceLabels {
  /** Whether the bar should render at all (flag on AND key-navigation modality). */
  readonly visible: boolean;
  /** Breadcrumb segments, capped to {@link MAX_BREADCRUMB_SEGMENTS} (tail kept). */
  readonly breadcrumb: readonly string[];
  /** Left soft key — Back / Close / Done / Cancel depending on the back chain, or null where Back does nothing. */
  readonly left: string | null;
  /** Center / OK key — Open / Edit / Select / Toggle / Adjust / Press, or null. */
  readonly center: string | null;
  /** Right soft key — "Delete" in a T9 field with text, "Menu" when a context menu exists, else hidden (null). */
  readonly right: string | null;
  /** The `0` hint — "Game Mode" where the shortcut applies, else hidden (null). */
  readonly shortcut: string | null;
}

/** OK-key label per control kind (CONFIRMED DECISION 3). */
const CENTER_LABEL_BY_KIND: Record<FocusKind, string> = {
  group: "Open",
  button: "Press",
  expand: "Expand",
  collapse: "Collapse",
  link: "Open",
  menu: "Open menu",
  field: "Edit",
  select: "Select",
  switch: "Toggle",
  slider: "Adjust",
  tab: "Open",
  status: "",
  none: "",
};

/** Every word the OK key can read on a control, in the order the guides list them. */
export const OK_KEY_WORDS: readonly string[] = [
  "Open",
  "Press",
  "Edit",
  "Select",
  "Toggle",
  "Adjust",
  "Expand",
  "Collapse",
  "Open menu",
];

/** What OK reads on a control of no kind the table above names, so the key never shows without a word. */
const GENERIC_CENTER_LABEL = "Press";
const FIELD_DONE_WORD = "Done";
const CANCEL_WORD = "Cancel";
const LEAVE_APP_WORD = "Leave app";
const LAYER_SELECT_WORD = "Select";

/** Set on a surface to say what Back does there, so the left word of the key bar is never a guess. */
export const BACK_ACTION_ATTR = "data-back-action";

export type BackAction = "back" | "cancel" | "done" | "none";

const BACK_ACTIONS: readonly string[] = ["back", "cancel", "done", "none"];

export const parseBackAction = (value: string | null | undefined): BackAction | null =>
  value !== null && value !== undefined && BACK_ACTIONS.includes(value) ? (value as BackAction) : null;

/** Set on a control whose OK-key label is a verb of its own, such as a seek bar that Left/Right moves. */
export const CENTER_VERB_ATTR = "data-key-nav-verb";

/** The compact 480×640 profile only has room for the last few breadcrumb segments. */
export const MAX_BREADCRUMB_SEGMENTS = 3;

/**
 * Set by an open overlay that opens its own menu, so the bar can say so. The value names the key
 * that opens it: the right soft key, or Back, in which case the right soft key deletes as it does
 * in a T9 field.
 */
export const SOFT_KEY_MENU_ATTR = "data-key-nav-soft-key-menu";

/** Set on that menu itself while it is open. */
export const SOFT_KEY_MENU_PANEL_ATTR = "data-key-nav-soft-key-menu-panel";

export type SoftKeyMenuKey = "softRight" | "back";

export const openOverlayOffersSoftKeyMenu = (doc: Document = document): boolean =>
  selectorPresence(doc, `[${SOFT_KEY_MENU_ATTR}]`, [SOFT_KEY_MENU_ATTR]).isPresent();

/**
 * PURE: the labels while an overlay that drives its own keys offers a soft-key menu. The D-pad
 * belongs to the overlay, so the bar names the way to the menu, the way out or the delete key, and
 * OK only where it types RETURN.
 */
export const resolveSoftKeyMenuOverlayLabels = (
  visible: boolean,
  overlayTitle: string | null,
  menuKey: SoftKeyMenuKey,
): GuidanceLabels => {
  const words = getKeyLabels();
  return {
    visible,
    breadcrumb: overlayTitle ? [overlayTitle] : [],
    left: menuKey === "back" ? words.menuWord : words.closeWord,
    center: menuKey === "back" ? "Return" : null,
    right: menuKey === "back" ? words.deleteWord : words.menuWord,
    shortcut: null,
  };
};

/** Set on the search overlay, which handles its own keys: Up and Down pick a result, OK opens it, Back closes. */
export const SEARCH_OVERLAY_ATTR = "data-key-nav-search-overlay";

/** PURE: the labels while the search overlay is up. */
export const resolveSearchOverlayLabels = (visible: boolean): GuidanceLabels => ({
  visible,
  breadcrumb: ["Search"],
  left: getKeyLabels().closeWord,
  center: "Open",
  right: null,
  shortcut: null,
});

/** PURE: the labels while that menu is open. */
export const resolveSoftKeyMenuPanelLabels = (
  visible: boolean,
  menuTitle: string | null,
  entryLabel: string | null = null,
): GuidanceLabels => ({
  visible,
  breadcrumb: [menuTitle, entryLabel].filter((segment): segment is string => Boolean(segment)),
  left: getKeyLabels().closeWord,
  center: "Select",
  right: null,
  shortcut: null,
});

/** A context menu the ring can open for the current item / scope on `openMenu`. */
export const CONTEXT_MENU_SELECTOR = '[data-key-nav-menu],[aria-haspopup="menu"],[aria-haspopup="true"]';

const longest = (words: readonly string[]) =>
  words.reduce((widest, word) => (word.length > widest.length ? word : widest));

/** The longest word each soft key and OK can show, to size the key bar for. */
export const widestGuidanceWords = (): { left: string; center: string; right: string } => {
  const words = getKeyLabels();
  return {
    left: longest([words.backWord, words.closeWord, FIELD_DONE_WORD, CANCEL_WORD, LEAVE_APP_WORD]),
    center: longest([...OK_KEY_WORDS, LAYER_SELECT_WORD, FIELD_DONE_WORD, GENERIC_CENTER_LABEL]),
    right: longest([words.menuWord, words.deleteWord]),
  };
};

const wordForBackAction = (action: BackAction, words: ReturnType<typeof getKeyLabels>): string | null => {
  if (action === "back") return words.backWord;
  if (action === "cancel") return CANCEL_WORD;
  if (action === "done") return FIELD_DONE_WORD;
  return null;
};

const resolveLeftWord = (state: GuidanceState, words: ReturnType<typeof getKeyLabels>): string | null => {
  if (state.layerOpen || state.toastOpen) return words.closeWord;
  if (state.backAction) return wordForBackAction(state.backAction, words);
  if (state.fieldEngaged) return FIELD_DONE_WORD;
  if (state.overlayOpen) return words.closeWord;
  if (state.atRoot && state.backLeavesApp) return LEAVE_APP_WORD;
  if (state.atRoot && state.previousRoute === false) return null;
  return words.backWord;
};

/**
 * PURE: derive the soft-key labels + breadcrumb from a {@link GuidanceState}.
 *
 * The back-chain order (CONFIRMED DECISION 2) drives the left/center labels:
 * an open ring layer or a closable notification → Close; what a surface declares with
 * {@link BACK_ACTION_ATTR}; an engaged field → Done; an open overlay → Close; at the top of the
 * session's first page, where Back sends the app to the background → Leave app, or no word where
 * there is no previous route either; otherwise Back, inside a card as at the top of a page.
 * "Exit" read as leaving the app when the key only left a card.
 */
export const resolveGuidanceLabels = (state: GuidanceState): GuidanceLabels => {
  const visible = state.enabled && state.modality === "key-navigation";
  const breadcrumb = state.breadcrumb.slice(-MAX_BREADCRUMB_SEGMENTS);

  const words = getKeyLabels();
  const left = resolveLeftWord(state, words);

  let center: string | null;
  if (state.layerOpen) center = LAYER_SELECT_WORD;
  else if (state.fieldEngaged) center = FIELD_DONE_WORD;
  else if (!state.hasCurrent || state.currentKind === "status") center = null;
  else center = state.centerVerb || CENTER_LABEL_BY_KIND[state.currentKind] || GENERIC_CENTER_LABEL;

  let right: string | null = null;
  if (state.fieldDeletes) right = words.deleteWord;
  else if (state.hasMenu) right = words.menuWord;
  else if (state.quickMenu && !state.layerOpen && !state.fieldEngaged) right = words.menuWord;
  const shortcut = state.gameModeShortcut ? "Game Mode" : null;

  return { visible, breadcrumb, left, center, right, shortcut };
};

/**
 * Classify a single element for the OK-key label. `isGroup` (a ring concept, not
 * a DOM one — it means "has enabled children") wins, so a card always reads as a
 * group; otherwise the tag/role decides. Detection order matters: a Radix Select
 * trigger is a `<button role="combobox">`, so combobox/listbox is tested before
 * the generic button fallthrough.
 */
export const classifyFocusKind = (element: Element | null, isGroup: boolean): FocusKind => {
  if (isGroup) return "group";
  if (!element) return "none";
  const role = element.getAttribute("role");
  const tag = element.tagName;
  if (role === "slider") return "slider";
  if (role === "status" || element.hasAttribute(READING_STOP_ATTR)) return "status";
  if (role === "tab") return "tab";
  if (
    role === "switch" ||
    role === "checkbox" ||
    role === "radio" ||
    role === "menuitemcheckbox" ||
    role === "menuitemradio"
  )
    return "switch";
  if (role === "combobox" || element.getAttribute("aria-haspopup") === "listbox") return "select";
  const popup = element.getAttribute("aria-haspopup");
  if (popup === "menu" || popup === "true") return "menu";
  if (popup === "dialog") return "link";
  if (element.getAttribute("aria-pressed") !== null) return "switch";
  if (tag === "SELECT") return "select";
  if (tag === "INPUT") {
    const type = (element as HTMLInputElement).type;
    if (type === "checkbox" || type === "radio") return "switch";
    if (type === "button" || type === "submit" || type === "reset") return "button";
    return "field";
  }
  if (tag === "TEXTAREA") return "field";
  if (element instanceof HTMLElement && element.isContentEditable) return "field";
  if (tag === "A") return element.hasAttribute("href") ? "link" : "button";
  const expanded = element.hasAttribute("aria-haspopup") ? null : element.getAttribute("aria-expanded");
  if (expanded === "true") return "collapse";
  if (expanded === "false") return "expand";
  if (tag === "BUTTON" || role === "button" || role === "menuitem") return "button";
  return "button";
};

/** Collapse whitespace and cap length so a breadcrumb segment stays one short line. */
const tidyLabel = (raw: string): string => {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  return collapsed.length > 32 ? `${collapsed.slice(0, 31)}…` : collapsed;
};

/**
 * The first line of what the element shows. `textContent` joins a title and the description
 * under it without a space, and includes text the layout hides: a section header read
 * "ConnectionSaved devices, discov…". The rendered text keeps lines apart and leaves hidden text
 * out, and its first line is the title. Environments without layout fall back to `textContent`.
 * Key caps and hidden glyphs are lines of their own in a flex row and never the control's name:
 * the Quick menu's "6 Docs" entry read "6", and its close button read "×".
 */
const firstLineOf = (element: Element): string | null => {
  const rendered = element instanceof HTMLElement ? element.innerText : undefined;
  const text = typeof rendered === "string" ? rendered : element.textContent;
  const decorations = new Set(
    Array.from(element.querySelectorAll('kbd, [aria-hidden="true"]'), (decoration) => decoration.textContent?.trim()),
  );
  const lines = text?.split("\n").map((line) => line.trim()) ?? [];
  return (
    lines.find((line) => line.length > 0 && !decorations.has(line)) ?? lines.find((line) => line.length > 0) ?? null
  );
};

/*
 * `innerText` lays the page out, and the bar asks for the selected control's name after every ring scan. A scan
 * that finds the same text under the same element reuses the answer: 91 ms on the keypad phone for a tall card.
 */
const firstLineCache = new WeakMap<Element, { content: string; line: string | null }>();

const renderedFirstLine = (element: Element): string | null => {
  const content = `${element.ownerDocument.documentElement.dataset.displayProfile ?? ""}|${element.textContent ?? ""}`;
  const cached = firstLineCache.get(element);
  if (cached?.content === content) return cached.line;
  const line = firstLineOf(element);
  firstLineCache.set(element, { content, line });
  return line;
};

const nonBlank = (value: string | null | undefined): string | null => (value && value.trim() ? value : null);

const labelledByName = (element: Element): string | null => {
  const ids = element.getAttribute("aria-labelledby")?.split(/\s+/).filter(Boolean) ?? [];
  const texts = ids.map((id) => element.ownerDocument.getElementById(id)?.textContent?.trim() ?? "").filter(Boolean);
  return texts.length > 0 ? texts.join(" ") : null;
};

/** A wrapping label's own words, without the text of the control inside it (a select's options). */
const textAround = (label: Element, control: Element): string | null => {
  const walker = label.ownerDocument.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (control.contains(node) || node.parentElement?.closest('kbd, [aria-hidden="true"]')) continue;
    parts.push(node.textContent ?? "");
  }
  return nonBlank(parts.join(" "));
};

/** The `<label for>` or wrapping `<label>` that names a form control or a button-based switch. */
const associatedLabelName = (element: Element): string | null => {
  const forLabels = element.id
    ? Array.from(element.ownerDocument.querySelectorAll<HTMLLabelElement>("label[for]")).filter(
        (label) => label.htmlFor === element.id,
      )
    : [];
  for (const label of [...forLabels, element.closest("label")]) {
    if (!label) continue;
    const name = label.contains(element) ? textAround(label, element) : renderedFirstLine(label);
    if (name) return name;
  }
  return null;
};

/**
 * A short human label for the current element, for the breadcrumb tail, in the order an accessible
 * name is computed: `aria-labelledby`, `aria-label`, an associated `<label>`, the element's own text,
 * then placeholder and title. Settings rows name their checkboxes and fields with `<label for>`, so
 * reading only `aria-label` and text left them as "Navigation", and a select as its value.
 * Returns `null` when nothing readable is found.
 */
export const accessibleLabelFor = (element: Element | null): string | null => {
  if (!element) return null;
  const name =
    labelledByName(element) ??
    nonBlank(element.getAttribute("aria-label")) ??
    associatedLabelName(element) ??
    renderedFirstLine(element) ??
    nonBlank(element.getAttribute("placeholder")) ??
    nonBlank(element.getAttribute("title"));
  return name ? tidyLabel(name) : null;
};

/**
 * A short name a control gives the guidance bar, where its accessible name is a full sentence. The
 * health badge is named "Connected to c64u, system healthy" for assistive technology, which the
 * bar's one line on a 320 px screen cut to "Connected to c64u, s…".
 */
export const GUIDANCE_LABEL_ATTR = "data-guidance-label";

/** The breadcrumb's name for the current element: its short guidance label, else its accessible name. */
export const guidanceLabelFor = (element: Element | null): string | null => {
  const short = element ? nonBlank(element.getAttribute(GUIDANCE_LABEL_ATTR)) : null;
  return short ? tidyLabel(short) : accessibleLabelFor(element);
};

/**
 * The context-menu trigger of `element`: itself, one in its `[data-key-nav-menu-host]`, or one inside
 * a single ring stop. A group has none: its triggers belong to the rows inside it.
 */
export const findContextMenuTrigger = (element: Element | null, isGroup: boolean): HTMLElement | null => {
  if (!element) return null;
  if (element.matches(CONTEXT_MENU_SELECTOR)) return element as HTMLElement;
  const host = element.closest("[data-key-nav-menu-host]");
  const scope = host ?? (isGroup ? null : element);
  return scope?.querySelector<HTMLElement>(CONTEXT_MENU_SELECTOR) ?? null;
};

/** Whether `element` exposes a context menu of its own; see {@link findContextMenuTrigger}. */
export const hasContextMenu = (element: Element | null, isGroup = false): boolean =>
  findContextMenuTrigger(element, isGroup) !== null;
