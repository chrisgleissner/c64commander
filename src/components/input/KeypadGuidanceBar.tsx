/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Context guidance bar — the keypad-first device's soft-key + breadcrumb strip
 * (CONFIRMED DECISION 3). A fixed overlay (no page reflow) that names the current
 * scope and labels the Back / OK / Menu keys for whatever the ring is on.
 *
 * Visibility is the SAME gate as the highlight: it shows only when the keypad
 * flag is on AND modality is `key-navigation`, and disappears the instant a
 * pointer/touch flips modality. It adds zero pointer/touch regression
 * (`pointer-events: none`, hidden in pointer modality).
 *
 * IMPLEMENTATION: the skeleton is rendered once (declarative, styled) and never
 * re-renders; its text + visibility are updated IMPERATIVELY from the provider's
 * ring-change subscription — exactly mirroring `refreshHighlight`. There is NO
 * React state here, so there is no setState-in-effect re-render loop (the
 * project's known coverage hang) and no `act()` churn from the engine's async
 * re-scans. All label text comes from the PURE {@link resolveGuidanceLabels};
 * this component only assembles the DOM-free snapshot and writes the result.
 */

import { backLeavesApp, hasPreviousRoute } from "@/lib/navigation/navigateBack";
import type { fitKeyPictures as FitKeyPictures } from "@/components/input/keyBarFit";
import type { PhoneKeyId } from "@/lib/input/keypadPhoneKeys";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useInRouterContext, useLocation } from "react-router-dom";

import { useConnectionState } from "@/hooks/useConnectionState";
import { useFeatureFlagValue } from "@/hooks/useFeatureFlags";
import { useGameModeAvailable } from "@/hooks/useGameModeAvailable";
import { useFocusNavigationContext, type FocusNavigationContextValue } from "@/hooks/useFocusNavigation";
import { TOUR_ACTIVE_ATTRIBUTE } from "@/lib/tour/tourState";
import {
  accessibleLabelFor,
  BACK_ACTION_ATTR,
  guidanceLabelFor,
  CENTER_VERB_ATTR,
  parseBackAction,
  classifyFocusKind,
  getInputModality,
  hasContextMenu,
  openOverlayOffersSoftKeyMenu,
  resolveGuidanceLabels,
  widestGuidanceWords,
  resolveSearchOverlayLabels,
  SEARCH_OVERLAY_ATTR,
  resolveSoftKeyMenuOverlayLabels,
  resolveSoftKeyMenuPanelLabels,
  SKIP_ATTR,
  SOFT_KEY_MENU_ATTR,
  SOFT_KEY_MENU_PANEL_ATTR,
  type BackAction,
  type GuidanceLabels,
  type GuidanceState,
} from "@/lib/input";
import {
  isAnyOverlayOpen,
  isClosableToastOpen,
  isSingleLineField,
  OPEN_OVERLAY_ANCESTOR_SELECTOR,
  subscribeOverlayPresence,
  subscribeToastPresence,
} from "@/lib/input/eventTargets";
import { FIELD_FRAME_ATTR } from "@/lib/input/ringDom";
import { isT9Field } from "@/lib/input/t9FieldComposer";
import { isDefaultT9InputEnabled } from "@/lib/input/t9Defaults";
import { KEYPAD_GUIDANCE_RESERVE_EVENT } from "@/lib/ui/keypadGuidanceReserve";
import { getKeyLabels, usesSoftKeyLayout } from "@/lib/variant/keyLabels";

type KeyPosition = "left" | "center" | "right";

/** Fits the key pictures to the bar; loaded with them, as there is nothing to fit until they are shown. */
let fitKeyPictures: typeof FitKeyPictures | null = null;

/** Only the keypad edition draws the keys, so the other editions do not load their outlines at startup. */
const KeypadPhonePicture = lazy(() =>
  Promise.all([import("@/components/input/KeypadPhonePicture"), import("@/components/input/keyBarFit")]).then(
    ([picture, fit]) => {
      fitKeyPictures = fit.fitKeyPictures;
      return { default: picture.KeypadPhonePicture };
    },
  ),
);

const KEY_AT: Readonly<Record<KeyPosition, PhoneKeyId>> = { left: "softLeft", center: "ok", right: "softRight" };

/** Runs once its Suspense boundary has put the loaded pictures on the page. */
const WhenShown = ({ run }: { run: () => void }) => {
  useLayoutEffect(run, [run]);
  return null;
};

/** The top of the phone's keypad, with the key that does the action filled in. */
const KeyRowPicture = ({ position, onShown }: { position: KeyPosition; onShown: () => void }) => (
  <span className="keypad-guidance-cap keypad-guidance-cap-picture" data-key-position={position}>
    <Suspense fallback={<svg aria-hidden="true" data-part="top" />}>
      <KeypadPhonePicture highlight={[KEY_AT[position]]} part="top" />
      <KeypadPhonePicture highlight={[KEY_AT[position]]} part="key" />
      <WhenShown run={onShown} />
    </Suspense>
  </span>
);

/** Assemble the DOM-free {@link GuidanceState} the pure resolver consumes. */
const buildGuidanceState = (
  context: FocusNavigationContextValue,
  gameModeShortcut: boolean,
  t9Enabled: boolean,
  quickMenu: boolean,
): GuidanceState => {
  const { controller, engine, enabled } = context;
  const focus = controller.focus;
  const current = focus.current();
  const currentElement = current ? engine.elementForId(current.id) : null;
  const isGroup = focus.currentHasEnabledChildren();

  // Breadcrumb: the ancestor group labels we are inside, then the current item.
  const breadcrumb = engine.currentScopeChain().map((item) => item.group ?? item.id);
  const currentLabel = isGroup
    ? (current?.group ?? guidanceLabelFor(currentElement))
    : guidanceLabelFor(currentElement);
  if (currentLabel) breadcrumb.push(currentLabel);

  // OK on a card with a single control presses that control, so the bar names what it does.
  const children = current && isGroup ? focus.enabledChildrenOf(current.id) : [];
  const onlyControl = children.length === 1 && !focus.hasEnabledChildren(children[0].id) ? children[0] : null;
  const kindElement = onlyControl ? engine.elementForId(onlyControl.id) : currentElement;
  const currentKind = classifyFocusKind(kindElement, onlyControl ? false : isGroup);
  const centerVerb = kindElement?.getAttribute(CENTER_VERB_ATTR) ?? null;
  const overlayOpen = isAnyOverlayOpen();

  return {
    enabled,
    modality: getInputModality(),
    hasCurrent: current !== null,
    currentKind,
    centerVerb,
    breadcrumb,
    atRoot: focus.currentScopeParentId() === null,
    backLeavesApp: backLeavesApp(),
    fieldEngaged:
      controller.isFieldEngaged || isPageTextField(document.activeElement) || isFrameInput(document.activeElement),
    layerOpen: controller.layerDepth > 0,
    overlayOpen,
    backAction: declaredBackAction(overlayOpen),
    toastOpen: !overlayOpen && isClosableToastOpen(),
    previousRoute: hasPreviousRoute(),
    hasMenu: hasContextMenu(currentElement, isGroup) || openOverlayOffersSoftKeyMenu(),
    // Inside an open overlay the provider leaves the key to the overlay, so it opens no Quick menu.
    quickMenu: quickMenu && !overlayOpen,
    fieldDeletes: t9Enabled && isT9FieldWithText(document.activeElement),
    gameModeShortcut,
  };
};

/** A single-line field on a page, where OK and Back both leave the field. */
const isPageTextField = (element: Element | null): boolean =>
  isSingleLineField(element) && element.closest(OPEN_OVERLAY_ANCESTOR_SELECTOR) === null;

/** The input of a field row in a dialog while it is being edited: Back returns to the row and keeps the dialog. */
const isFrameInput = (element: Element | null): boolean => {
  if (!isSingleLineField(element)) return false;
  const frame = element.closest(`[${FIELD_FRAME_ATTR}]`);
  return frame !== null && frame !== element;
};

const isOpenOverlay = (element: Element): boolean => element.getAttribute("data-state") !== "closed";

/** The last open overlay in document order. Portalled overlays are the last children of the body, so the search stops early. */
const topmostOpenOverlay = (): Element | null => {
  for (let child = document.body.lastElementChild; child; child = child.previousElementSibling) {
    const overlays = child.matches(OPEN_OVERLAY_ANCESTOR_SELECTOR)
      ? [child]
      : Array.from(child.querySelectorAll(OPEN_OVERLAY_ANCESTOR_SELECTOR));
    const open = overlays.filter(isOpenOverlay);
    if (open.length > 0) return open[open.length - 1];
  }
  return null;
};

/** What Back does where the keys are: the field row being edited, else the nearest declaration, else the topmost overlay's. */
const declaredBackAction = (overlayOpen: boolean): BackAction | null => {
  const focused = document.activeElement;
  if (isFrameInput(focused)) return "done";
  const nearest = parseBackAction(focused?.closest(`[${BACK_ACTION_ATTR}]`)?.getAttribute(BACK_ACTION_ATTR));
  if (nearest) return nearest;
  return overlayOpen ? parseBackAction(topmostOpenOverlay()?.getAttribute(BACK_ACTION_ATTR)) : null;
};

const isT9FieldWithText = (element: Element | null): boolean => isT9Field(element) && element.value.length > 0;

/** The two pages where entering Game Mode is the obvious next thing to do. */
const GAME_MODE_SHORTCUT_PATHS = new Set(["/", "/play"]);

const currentPathname = (): string => (typeof window === "undefined" ? "" : window.location.pathname);

/**
 * Refreshes the bar when the route changes.
 *
 * The bar reads the path imperatively so it stays renderable outside a Router, but the path
 * still has to be re-read when it changes: navigating off `/` or `/play` must drop the Game
 * Mode hint straight away, not whenever the next unrelated ring change happens to arrive. A
 * `popstate` listener would not do — in-app navigation is `pushState`, which fires no event.
 *
 * So the router subscription lives in a child that is mounted ONLY when there is a Router,
 * which keeps `useLocation` off the bar's own render path.
 */
const RouteChangeRefresh = ({ onRouteChange }: { onRouteChange: () => void }) => {
  const { pathname } = useLocation();
  useEffect(() => {
    onRouteChange();
  }, [pathname, onRouteChange]);
  return null;
};

const isGameModeShortcutPath = (pathname: string): boolean => GAME_MODE_SHORTCUT_PATHS.has(pathname);

const dialogTitle = (dialog: Element): string | null =>
  accessibleLabelFor(document.getElementById(dialog.getAttribute("aria-labelledby") ?? ""));

/** Labels for a focused dialog that drives its own keys and opens a menu of its own, or for that menu. */
const softKeyMenuOverlayLabels = (visible: boolean): GuidanceLabels | null => {
  const focused = document.activeElement;
  const panel = focused?.closest(`[role="dialog"][${SOFT_KEY_MENU_PANEL_ATTR}]`);
  if (panel) {
    const entry = focused !== panel ? accessibleLabelFor(focused) : null;
    return resolveSoftKeyMenuPanelLabels(visible, dialogTitle(panel), entry);
  }
  if (focused?.closest(`[role="dialog"][${SEARCH_OVERLAY_ATTR}]`)) return resolveSearchOverlayLabels(visible);
  const overlay = focused?.closest(`[role="dialog"][${SKIP_ATTR}][${SOFT_KEY_MENU_ATTR}]`);
  if (!overlay) return null;
  const menuKey = overlay.getAttribute(SOFT_KEY_MENU_ATTR) === "back" ? "back" : "softRight";
  return resolveSoftKeyMenuOverlayLabels(visible, dialogTitle(overlay), menuKey);
};

/**
 * Imperative writes with a VALUE-EQUALITY BAIL — only touch the DOM when the value
 * actually changed. This is load-bearing, not just an optimisation: the engine's
 * MutationObserver watches the whole body subtree, and a redundant write here
 * (text-node replacement, attribute toggle) would queue a mutation → re-scan →
 * `onAfterAssemble` → notifyRing → another write … i.e. an infinite refresh loop
 * (the project's CPU-pegged coverage hang). Writing only on real change makes the
 * cycle converge after one settle.
 */
const setTextIfChanged = (element: HTMLElement | null, text: string): void => {
  if (element && element.textContent !== text) element.textContent = text;
};
const setAttrIfChanged = (element: HTMLElement | null, name: string, value: string): void => {
  if (element && element.getAttribute(name) !== value) element.setAttribute(name, value);
};

/**
 * Reserve the bar's height at the bottom of the page content while it is showing.
 *
 * The bar is `position: fixed` above the tab bar, so without this it covers the last 32 CSS px of
 * the scroll box — on a 320x427 screen that is 15% of the 218 px of scrollable height, and the
 * content underneath simply cannot be read. The reservation goes on the content stack rather than
 * on `.page-shell` itself: that scroll box must not gain a bottom reservation of any kind (BUG-066
 * and BUG-072 both did and were reverted; `tests/unit/pageShellClearance.test.ts` locks it).
 */
let reserveWanted: boolean | null = null;

/*
 * Applied once the current script has finished. Opening a dialog hid the bar and showed it again
 * within one task, and each write of this variable on <html> restyles the whole document: two
 * full style recalculations, about 130 ms each at 6x CPU throttling, for no visible change. The
 * ring flushes it early before it scrolls the first key's stop, which must clear the bar just shown.
 */
export const flushReservedGuidanceHeight = (): void => {
  const reserved = reserveWanted;
  reserveWanted = null;
  if (reserved === null) return;
  const root = document.documentElement;
  const next = reserved ? "var(--keypad-guidance-bar-height)" : "0px";
  if (root.style.getPropertyValue("--keypad-guidance-reserved-height") === next) return;
  root.style.setProperty("--keypad-guidance-reserved-height", next);
  // Dialogs are placed in JavaScript and have to be placed again when the bar appears under them.
  window.dispatchEvent(new Event(KEYPAD_GUIDANCE_RESERVE_EVENT));
};

export const reserveGuidanceHeight = (reserved: boolean): void => {
  if (typeof document === "undefined") return;
  if (reserveWanted === null) queueMicrotask(flushReservedGuidanceHeight);
  reserveWanted = reserved;
};

/**
 * Set a slot's action word, or drop it when it only repeats the key cap beside it.
 *
 * The left soft key is labelled "Back" and its commonest action is also "Back", so the bar read
 * "Back Back". On a 320 px screen that redundancy is not free: it pushed the row past the viewport
 * and truncated the next key's word to "Acti…", which is the one that actually needed saying.
 */
const isCompactProfile = (): boolean =>
  typeof document !== "undefined" && document.documentElement.dataset.displayProfile === "compact";

/** On the smallest screen "Select" on an entry of a soft-key menu is dropped: it cut "Close Remote Input" to "Close Remote…". */
const wordTheCapSays = (label: string): boolean =>
  label === "Select" && document.activeElement?.closest(`[${SOFT_KEY_MENU_PANEL_ATTR}]`) != null;

const setActionText = (action: HTMLElement | null, cap: string, label: string): void => {
  const repeatsCap = label.trim().toLowerCase() === cap.toLowerCase();
  const capSaysIt = cap !== "" && isCompactProfile() && wordTheCapSays(label);
  setTextIfChanged(action, repeatsCap || capSaysIt ? "" : label);
};

/**
 * The breadcrumb, as much of it as the screen can carry.
 *
 * On the smallest screen the breadcrumb gets whatever the key legend does not need — around 80 px.
 * A joined trail truncates from the right, so "Drives › Reset" would render as "Drives › Re…" and
 * lose the part that says where the reader actually is. Compact therefore shows the last segment
 * alone, which is the answer to "where am I" and fits.
 */
const formatBreadcrumb = (segments: readonly string[]): string => {
  if (segments.length === 0) return "Navigation";
  return isCompactProfile() ? segments[segments.length - 1] : segments.join("  ›  ");
};

/** A key that does nothing keeps its place so the other words stay where they are, and shows no cap or word. */
const setKeyUnused = (key: HTMLElement | null, unused: boolean): void => {
  if (!key || key.hasAttribute("data-unused") === unused) return;
  if (unused) key.setAttribute("data-unused", "");
  else key.removeAttribute("data-unused");
};

/** Show/hide a soft-key slot and set its action text, each guarded by a value bail. */
const applySlot = (slot: HTMLElement | null, action: HTMLElement | null, label: string | null, cap = ""): void => {
  if (!slot || !action) return;
  if (label) {
    setActionText(action, cap, label);
    if (slot.hasAttribute("hidden")) slot.removeAttribute("hidden");
  } else if (!slot.hasAttribute("hidden")) {
    slot.setAttribute("hidden", "");
  }
};

/** `quickMenu`: the right soft key opens the Quick menu wherever the item has no menu of its own. */
export const KeypadGuidanceBar = ({ quickMenu = false }: { quickMenu?: boolean }) => {
  const softKeys = usesSoftKeyLayout();
  const context = useFocusNavigationContext();
  const connection = useConnectionState();
  const gameModeAvailable = useGameModeAvailable() && connection.state === "REAL_CONNECTED";
  const t9Enabled = useFeatureFlagValue("keypad_input_enabled") && isDefaultT9InputEnabled();
  const rootRef = useRef<HTMLDivElement>(null);
  const breadcrumbRef = useRef<HTMLSpanElement>(null);
  const leftSlotRef = useRef<HTMLSpanElement>(null);
  const leftActionRef = useRef<HTMLSpanElement>(null);
  const centerSlotRef = useRef<HTMLSpanElement>(null);
  const centerActionRef = useRef<HTMLSpanElement>(null);
  const rightSlotRef = useRef<HTMLSpanElement>(null);
  const rightActionRef = useRef<HTMLSpanElement>(null);
  const shortcutSlotRef = useRef<HTMLSpanElement>(null);
  const shortcutActionRef = useRef<HTMLSpanElement>(null);

  // Called unconditionally and safe with no Router above; `useLocation` is not.
  const inRouter = useInRouterContext();

  const refresh = useCallback(() => {
    const root = rootRef.current;
    if (!root || !context) return;
    // The path is read at refresh time rather than through `useLocation`: the bar
    // already refreshes on every ring change and modality flip, and a router hook
    // would make this piece of chrome unrenderable outside a Router.
    const ringLabels = resolveGuidanceLabels(
      buildGuidanceState(context, gameModeAvailable && isGameModeShortcutPath(currentPathname()), t9Enabled, quickMenu),
    );
    const labels = softKeyMenuOverlayLabels(ringLabels.visible) ?? ringLabels;
    /*
     * The tour owns the keys while it runs, so this bar would be advertising actions that do not
     * happen — and on a 320 x 427 screen it is drawn over the tour's own caption, covering the title
     * of the step being explained. It reads the attribute the tour already sets on <html>, the same
     * one swipe navigation and Home read.
     */
    const duringTour = document.documentElement.hasAttribute(TOUR_ACTIVE_ATTRIBUTE);
    // Search is a dialog that drives its own keys, so the ring's labels behind it (the control the
    // search was opened from) say nothing about what the keys do there.
    const keysOwnedByDialog =
      labels === ringLabels && isAnyOverlayOpen() && document.querySelector(`[role="dialog"][${SKIP_ATTR}]`) !== null;
    if (!labels.visible || duringTour || keysOwnedByDialog) {
      setAttrIfChanged(root, "data-visible", "false");
      reserveGuidanceHeight(false);
      return;
    }
    setAttrIfChanged(root, "data-visible", "true");
    reserveGuidanceHeight(true);
    // One joined text node (not per-segment elements): the bar is aria-hidden
    // chrome that mirrors on-screen text, so a single string keeps it out of
    // role/text queries for the real controls behind it.
    setTextIfChanged(breadcrumbRef.current, formatBreadcrumb(labels.breadcrumb));
    // A picture of the key row says nothing an action word could repeat, so no word is dropped.
    const caps = softKeys ? { leftCap: "", centerCap: "", rightCap: "" } : getKeyLabels();
    setKeyUnused(leftSlotRef.current, labels.left === null);
    setActionText(leftActionRef.current, caps.leftCap, labels.left ?? "");
    applySlot(centerSlotRef.current, centerActionRef.current, labels.center, caps.centerCap);
    applySlot(rightSlotRef.current, rightActionRef.current, labels.right, caps.rightCap);
    applySlot(shortcutSlotRef.current, shortcutActionRef.current, labels.shortcut);
    if (softKeys) fitKeyPictures?.(root, widestGuidanceWords());
  }, [context, gameModeAvailable, t9Enabled, softKeys, quickMenu]);

  // Subscribe imperatively (mirrors refreshHighlight). The provider's notifyRing
  // fans out here on assembly, on each handled key, and on a modality flip, so
  // one subscription covers visibility + content. No React state → no re-render.
  useEffect(() => {
    if (!context) return;
    refresh();
    // Typing into a field is not a ring change, but it decides whether the right soft key deletes.
    // A field whose own T9 composer sets its value through React state fires no input event, so a
    // key pressed in a field is listened for too. The native shell forwards the soft keys as a
    // keydown only. Keys elsewhere already refresh the bar through the ring.
    const fieldEvents = ["input", "focusin", "focusout"] as const;
    const refreshAfterFieldKey = (event: KeyboardEvent) => {
      if (isT9Field(event.target)) refresh();
    };
    fieldEvents.forEach((type) => document.addEventListener(type, refresh));
    document.addEventListener("keydown", refreshAfterFieldKey);
    const unsubscribe = context.subscribeRingChange(refresh);
    const unsubscribeOverlays = subscribeOverlayPresence(refresh);
    const unsubscribeToasts = subscribeToastPresence(refresh);
    const root = rootRef.current;
    const resize = softKeys && root && typeof ResizeObserver !== "undefined" ? new ResizeObserver(refresh) : null;
    if (resize && root) resize.observe(root);
    return () => {
      fieldEvents.forEach((type) => document.removeEventListener(type, refresh));
      document.removeEventListener("keydown", refreshAfterFieldKey);
      unsubscribe();
      unsubscribeOverlays();
      unsubscribeToasts();
      resize?.disconnect();
    };
  }, [context, refresh, softKeys]);

  if (!context) return null;

  const caps = getKeyLabels();
  return (
    // aria-hidden: the focused element already conveys position/role to assistive
    // tech (it carries real DOM focus), so the bar is redundant chrome for AT and
    // must not spam a live region.
    <div
      ref={rootRef}
      className="keypad-guidance-bar"
      data-visible="false"
      data-layout={softKeys ? "soft-keys" : "legend"}
      data-testid="keypad-guidance-bar"
      aria-hidden="true"
    >
      {inRouter ? <RouteChangeRefresh onRouteChange={refresh} /> : null}
      <div className="keypad-guidance-breadcrumb" data-testid="keypad-guidance-breadcrumb">
        <span ref={breadcrumbRef} className="keypad-guidance-breadcrumb-text" />
      </div>
      <div className="keypad-guidance-keys">
        <span ref={leftSlotRef} className="keypad-guidance-key" data-soft="left" data-testid="keypad-guidance-left">
          {softKeys ? (
            <KeyRowPicture position="left" onShown={refresh} />
          ) : (
            <kbd className="keypad-guidance-cap">{caps.leftCap}</kbd>
          )}
          <span ref={leftActionRef} className="keypad-guidance-action" />
        </span>
        <span
          ref={centerSlotRef}
          className="keypad-guidance-key"
          data-soft="center"
          data-testid="keypad-guidance-center"
        >
          {softKeys ? (
            <KeyRowPicture position="center" onShown={refresh} />
          ) : (
            <kbd className="keypad-guidance-cap">{caps.centerCap}</kbd>
          )}
          <span ref={centerActionRef} className="keypad-guidance-action" />
        </span>
        <span
          ref={rightSlotRef}
          className="keypad-guidance-key"
          data-soft="right"
          data-testid="keypad-guidance-right"
          hidden
        >
          {softKeys ? (
            <KeyRowPicture position="right" onShown={refresh} />
          ) : (
            <kbd className="keypad-guidance-cap">{caps.rightCap}</kbd>
          )}
          <span ref={rightActionRef} className="keypad-guidance-action" />
        </span>
        <span
          ref={shortcutSlotRef}
          className="keypad-guidance-key"
          data-soft="shortcut"
          data-testid="keypad-guidance-shortcut"
          hidden
        >
          <kbd className="keypad-guidance-cap">0</kbd>
          <span ref={shortcutActionRef} className="keypad-guidance-action" />
        </span>
      </div>
    </div>
  );
};
