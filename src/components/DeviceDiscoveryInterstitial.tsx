/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useAppMode } from "@/lib/appMode/appModeStore";
import { logSetupJourney } from "@/lib/connection/setupJourneyLog";
import { thisAppConnectionSurfaceCopy } from "@/lib/connection/connectionSurfaceCopy";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, KeyRound, Plus, Settings, Wifi } from "lucide-react";
import { LazyConnectedHelpCard, LazyFirstLaunchSetupHint } from "@/components/connection/lazyConnectionHelp";
import { SearchNetworkAction } from "@/components/connection/SearchNetworkAction";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/hooks/use-toast";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useDeviceDiscovery } from "@/hooks/useDeviceDiscovery";
import { useCandidateInteraction } from "@/hooks/useCandidateInteraction";
import { useAutoConnectPending } from "@/hooks/useAutoConnectPending";
import { useDiscoveryResultsOnScreen } from "@/hooks/useDiscoveryResultsOnScreen";
import { useWelcomeActive } from "@/hooks/useWelcomeActive";
import { useSavedDevices } from "@/hooks/useSavedDevices";
import { useOwnedAttempt } from "@/hooks/useOwnedAttempt";
import { useConnectDiscoveredDevice } from "@/hooks/useConnectDiscoveredDevice";
import { useSavedDeviceSwitching } from "@/hooks/useSavedDeviceSwitching";
import { isOfflineSwitchResult, isUnfinishedSavedDeviceSwitch } from "@/lib/savedDevices/savedDeviceSwitchOutcome";
import { buildDeviceHostWithHttpPort } from "@/lib/c64api/hostConfig";
import { isAuthRequiredError } from "@/lib/c64api/transportErrors";
import { probeDeviceReachability, type ProbeInfoResult } from "@/lib/connection/connectionManager";
import { recordDiscoveryResult, recordManualHost } from "@/lib/connection/connectionHelpState";
import { MANUAL_ADDRESS_NO_ANSWER } from "@/lib/connection/connectionHelpMessages";
import { describeForUser } from "@/lib/userFacingErrors";
import {
  acknowledgeDeviceDiscoveryResults,
  discardUserStartedDeviceDiscovery,
  persistDiscoveredDevice,
  resolveDiscoveredCandidateIdentity,
  networkSearchAvailable,
  searchNetworkAddresses,
} from "@/lib/deviceDiscovery/discoveryManager";
import { addLog, buildErrorLogDetails } from "@/lib/logging";
import { formatDiscoveredDeviceSubtitle, formatDiscoveredDeviceTitle } from "@/lib/deviceDiscovery/display";
import { isAutomaticDiscoveryTrigger, type DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { splitSavedDeviceHostAndHttpPort } from "@/lib/savedDevices/host";
import { addSavedDevice, resolveCanonicalProductFamilyCode, updateSavedDevice } from "@/lib/savedDevices/store";
import { setPasswordForDevice } from "@/lib/secureStorage";
import { reportUserError } from "@/lib/uiErrors";

const NO_CANDIDATES: DeviceDiscoveryCandidate[] = [];
const surfaceCopy = thisAppConnectionSurfaceCopy();
const DEFAULT_FTP_PORT = 21;
const DEFAULT_TELNET_PORT = 23;

// One key per search, so a C64 that answers later, or the search ending, neither reopens a dismissed dialog nor opens it twice.
const buildDiscoveryDialogKey = (startedAt: string | null, completedAt: string | null) =>
  startedAt ?? completedAt ?? "unknown";

type PasswordIntent = {
  candidate: DeviceDiscoveryCandidate;
  action: "save" | "use";
};

type ManualPasswordTarget = {
  id: string;
  host: string;
  httpPort: number;
  deviceHost: string;
};

/** Ties the footer's Connect button to the manual-entry form it submits. */
const MANUAL_FORM_ID = "startup-manual-device-form";

const normalizeHostKey = (host: string) => host.trim().toLowerCase();

const focusManualHostField = () => document.getElementById("startup-manual-device-host")?.focus();

const buildManualDeviceId = (host: string, httpPort: number) =>
  `manual-${
    host
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "device"
  }-${httpPort}`;

export function DeviceDiscoveryInterstitial() {
  const navigate = useNavigate();
  const deviceDiscovery = useDeviceDiscovery();
  const connection = useConnectionState();
  const savedDevices = useSavedDevices();
  const switchSavedDevice = useSavedDeviceSwitching();
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [savedCandidateIds, setSavedCandidateIds] = useState<ReadonlySet<string>>(() => new Set());
  const [passwordIntent, setPasswordIntent] = useState<PasswordIntent | null>(null);
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [manualHostInput, setManualHostInput] = useState("");
  const [manualEngaged, setManualEngaged] = useState(false);
  const [addressFieldInUse, setAddressFieldInUse] = useState(false);
  const [manualPasswordTarget, setManualPasswordTarget] = useState<ManualPasswordTarget | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [searchingNetwork, setSearchingNetwork] = useState(false);
  const searchSupported = networkSearchAvailable();

  const discoveryKey = useMemo(
    () => buildDiscoveryDialogKey(deviceDiscovery.startedAt, deviceDiscovery.completedAt),
    [deviceDiscovery.startedAt, deviceDiscovery.completedAt],
  );
  const sidPlayer = useAppMode() === "sid-player";
  const welcomeActive = useWelcomeActive();
  const candidates = deviceDiscovery.candidates;
  const autoConnectPending = useAutoConnectPending(deviceDiscovery);
  useEffect(() => {
    if (deviceDiscovery.phase === "complete") recordDiscoveryResult(deviceDiscovery.candidates.length);
  }, [deviceDiscovery.phase, deviceDiscovery.completedAt, deviceDiscovery.candidates.length]);
  const hasCandidates = candidates.length > 0;

  const releaseInteraction = () => {
    setPasswordIntent(null);
    setPasswordInput("");
    setPasswordError(null);
    setManualHostInput("");
    setManualEngaged(false);
    setAddressFieldInUse(false);
    setManualPasswordTarget(null);
    setManualBusy(false);
    setManualError(null);
  };

  const connectionAttempt = useOwnedAttempt();
  const dismissCurrentDiscovery = () => {
    connectionAttempt.cancel();
    if (searchingNetwork) discardUserStartedDeviceDiscovery();
    recordManualHost(null);
    setDismissedKey(discoveryKey);
    // HARD19-028: acknowledge into the shared discovery store so ConnectionController's
    // automatic-reconnection gate stops treating these results as an unmade choice.
    // A component-local dismissedKey alone left every background probe/resume path
    // suspended for the rest of the session.
    acknowledgeDeviceDiscoveryResults();
    releaseInteraction();
  };

  const { busyCandidateId, connectCandidate } = useConnectDiscoveredDevice(dismissCurrentDiscovery);
  const interacting =
    addressFieldInUse ||
    manualHostInput !== "" ||
    manualPasswordTarget !== null ||
    passwordIntent !== null ||
    passwordInput !== "" ||
    manualBusy ||
    busyCandidateId !== null;
  useCandidateInteraction("picker", interacting, passwordIntent ? [passwordIntent.candidate.id] : []);
  // Away from home an empty scan is expected, so the host prompt is for setting up, not for a device that has worked.
  const hasWorkingDevice = savedDevices.devices.some((device) => Boolean(device.lastSuccessfulConnectionAt));
  // What a person is working in stays on screen whatever the search reports, until they submit, cancel or close.
  const searchWarrantsDialog =
    !autoConnectPending &&
    // A C64 that has answered is offered while the search goes on; an empty search is only reported once it ends.
    (deviceDiscovery.phase === "complete" ||
      deviceDiscovery.phase === "error" ||
      (deviceDiscovery.phase === "scanning" && (hasCandidates || searchingNetwork))) &&
    isAutomaticDiscoveryTrigger(deviceDiscovery.trigger) &&
    connection.state !== "DEMO_ACTIVE" &&
    // A scan that found nothing must not interrupt a connected app: "No C64 found" is
    // untrue once a probe has reached the device, and the modal scrim blocks the page
    // the user is on. The candidate picker stays exempt so a background reconnect
    // cannot yank away a choice the user is in the middle of making.
    (hasCandidates || (connection.state !== "REAL_CONNECTED" && !hasWorkingDevice));
  // A connection that came up on its own leaves nothing to choose or type, unless C64s are listed.
  const connectedWithNothingToChoose = connection.state === "REAL_CONNECTED" && !hasCandidates;
  const shouldOffer =
    !sidPlayer &&
    !welcomeActive &&
    !deviceDiscovery.acknowledged &&
    connection.state !== "DEMO_ACTIVE" &&
    ((interacting && !connectedWithNothingToChoose) || searchWarrantsDialog);
  const open = shouldOffer && dismissedKey !== discoveryKey;
  // The dialog is centered, so a list that grows moves every row above the new one. A dialog opened while the
  // search runs therefore keeps one list height until it closes, and later answers fill the space below.
  const listHeightHeldFor = useRef<string | null>(null);
  if (open && deviceDiscovery.phase === "scanning") listHeightHeldFor.current = discoveryKey;
  const holdListHeight = listHeightHeldFor.current === discoveryKey;
  useDiscoveryResultsOnScreen(open ? candidates : NO_CANDIDATES);
  // A typed address is only the subject of connection help while the dialog it was typed into is open.
  useEffect(() => {
    if (open) return;
    recordManualHost(null);
    if (interacting) releaseInteraction();
  }, [open, interacting]);

  useEffect(() => {
    if (passwordIntent && !candidates.some((candidate) => candidate.id === passwordIntent.candidate.id)) {
      setPasswordIntent(null);
      setPasswordInput("");
      setPasswordError(null);
    }
  }, [candidates, passwordIntent]);

  const searchThisNetwork = () => {
    setSearchingNetwork(true);
    searchNetworkAddresses(deviceDiscovery.trigger ?? "resume")
      .catch((error: unknown) => {
        addLog("warn", "Searching this network failed", buildErrorLogDetails(error as Error));
      })
      .finally(() => setSearchingNetwork(false));
  };

  const hasUsableSavedPassword = (candidate: DeviceDiscoveryCandidate) => {
    const savedDeviceId = candidate.alreadySavedDeviceId;
    if (!savedDeviceId) return false;
    return Boolean(savedDevices.devices.find((device) => device.id === savedDeviceId)?.hasPassword);
  };

  const requiresPasswordPrompt = (candidate: DeviceDiscoveryCandidate) =>
    candidate.requiresPassword && !hasUsableSavedPassword(candidate);

  const openPasswordPrompt = (candidate: DeviceDiscoveryCandidate, action: PasswordIntent["action"]) => {
    setPasswordIntent({ candidate, action });
    setPasswordInput("");
    setPasswordError(null);
  };

  const saveCandidate = async (candidate: DeviceDiscoveryCandidate, password?: string) => {
    const persisted = persistDiscoveredDevice(await resolveDiscoveredCandidateIdentity(candidate, password), {
      select: false,
    });
    if (password) {
      await setPasswordForDevice(persisted.deviceId, password);
      updateSavedDevice(persisted.deviceId, { hasPassword: true });
    }
    setSavedCandidateIds((previous) => new Set(previous).add(candidate.id));
    toast({ title: "Device saved" });
  };

  const handleSaveCandidate = async (candidate: DeviceDiscoveryCandidate, password?: string) => {
    if (!password && requiresPasswordPrompt(candidate)) {
      openPasswordPrompt(candidate, "save");
      return false;
    }
    try {
      await saveCandidate(candidate, password);
      return true;
    } catch (error) {
      reportUserError({
        operation: "DEVICE_DISCOVERY_SAVE",
        title: "Unable to save discovered device",
        description: (error as Error).message,
        error,
        deviceHost: candidate.address,
      });
      return false;
    }
  };

  const handleUseCandidate = async (candidate: DeviceDiscoveryCandidate, password?: string) => {
    if (!password && requiresPasswordPrompt(candidate)) {
      openPasswordPrompt(candidate, "use");
      return false;
    }
    const outcome = await connectCandidate(candidate, password, connectionAttempt.begin());
    const savedPasswordFailed = outcome === "failed" && candidate.requiresPassword && !password;
    if (savedPasswordFailed) openPasswordPrompt(candidate, "use");
    return outcome === "connected";
  };

  const handleConfirmPassword = async () => {
    if (manualPasswordTarget) {
      await handleConfirmManualPassword();
      return;
    }
    if (!passwordIntent) return;
    const password = passwordInput.trim();
    if (!password) {
      setPasswordError("Enter the network password for this device.");
      return;
    }
    setPasswordError(null);
    if (passwordIntent.action === "save") {
      const saved = await handleSaveCandidate(passwordIntent.candidate, password);
      if (saved) {
        setPasswordIntent(null);
        setPasswordInput("");
      }
      return;
    }
    const used = await handleUseCandidate(passwordIntent.candidate, password);
    if (used) {
      setPasswordIntent(null);
      setPasswordInput("");
    }
  };

  const resolveManualTarget = (): ManualPasswordTarget | null => {
    const trimmed = manualHostInput.trim();
    if (!trimmed) {
      setManualError("Enter your C64's name or address.");
      return null;
    }
    const { host, httpPort } = splitSavedDeviceHostAndHttpPort(trimmed);
    return {
      id:
        savedDevices.devices.find((device) => normalizeHostKey(device.host) === normalizeHostKey(host))?.id ??
        buildManualDeviceId(host, httpPort),
      host,
      httpPort,
      deviceHost: buildDeviceHostWithHttpPort(host, httpPort),
    };
  };

  const persistManualDevice = async (
    target: ManualPasswordTarget,
    probe: ProbeInfoResult,
    password?: string,
  ): Promise<string> => {
    const existing = savedDevices.devices.find(
      (device) => normalizeHostKey(device.host) === normalizeHostKey(target.host),
    );
    const product = resolveCanonicalProductFamilyCode(probe.deviceInfo?.product);
    if (existing) {
      updateSavedDevice(existing.id, {
        host: target.host,
        httpPort: target.httpPort,
        lastKnownProduct: product,
        lastKnownHostname: probe.deviceInfo?.hostname ?? null,
        lastKnownUniqueId: probe.deviceInfo?.unique_id ?? null,
        ...(password ? { hasPassword: true } : {}),
      });
      if (password) {
        await setPasswordForDevice(existing.id, password);
      }
      return existing.id;
    }
    addSavedDevice({
      id: target.id,
      name: "",
      host: target.host,
      type: product ?? "",
      typeSource: "INFERRED",
      httpPort: target.httpPort,
      ftpPort: DEFAULT_FTP_PORT,
      telnetPort: DEFAULT_TELNET_PORT,
      lastKnownProduct: product,
      lastKnownHostname: probe.deviceInfo?.hostname ?? null,
      lastKnownUniqueId: probe.deviceInfo?.unique_id ?? null,
      hasPassword: false,
    });
    if (password) {
      await setPasswordForDevice(target.id, password);
      updateSavedDevice(target.id, { hasPassword: true });
    }
    return target.id;
  };

  const switchToManualDevice = async (deviceId: string, host: string) => {
    const verification = await switchSavedDevice(deviceId);
    if (isUnfinishedSavedDeviceSwitch(verification)) return;
    if (isOfflineSwitchResult(verification)) {
      throw new Error(verification.error ?? `Saved ${host}, but it did not answer the connection check.`);
    }
    toast({ title: "Device selected" });
    dismissCurrentDiscovery();
  };

  const handleManualConnect = async () => {
    const target = resolveManualTarget();
    if (!target) return;
    recordManualHost(target.deviceHost);
    setManualBusy(true);
    setManualError(null);
    try {
      const probe = await probeDeviceReachability({ deviceHost: target.deviceHost });
      logSetupJourney("info", "Connection setup", { step: "manual-connect", outcome: probe.restOutcome ?? "unknown" });
      if (probe.ok) {
        const deviceId = await persistManualDevice(target, probe);
        await switchToManualDevice(deviceId, target.host);
        return;
      }
      if (isAuthRequiredError(probe.error)) {
        setManualPasswordTarget(target);
        setPasswordInput("");
        setPasswordError(null);
        return;
      }
      setManualError(MANUAL_ADDRESS_NO_ANSWER);
    } catch (error) {
      reportUserError({
        operation: "STARTUP_MANUAL_DEVICE_CONNECT",
        title: "Unable to connect to device",
        description: (error as Error).message,
        error,
        deviceHost: target.host,
      });
      setManualError(describeForUser(error));
    } finally {
      setManualBusy(false);
    }
  };

  const handleConfirmManualPassword = async () => {
    if (!manualPasswordTarget) return;
    const password = passwordInput.trim();
    if (!password) {
      setPasswordError("Enter the network password for this device.");
      return;
    }
    setManualBusy(true);
    setPasswordError(null);
    try {
      const probe = await probeDeviceReachability({ deviceHost: manualPasswordTarget.deviceHost, password });
      if (!probe.ok) {
        setPasswordError(
          isAuthRequiredError(probe.error)
            ? "The device rejected that password."
            : (probe.error ?? "The device did not answer."),
        );
        return;
      }
      const deviceId = await persistManualDevice(manualPasswordTarget, probe, password);
      await switchToManualDevice(deviceId, manualPasswordTarget.host);
    } catch (error) {
      reportUserError({
        operation: "STARTUP_MANUAL_DEVICE_PASSWORD",
        title: "Unable to apply password",
        description: (error as Error).message,
        error,
        deviceHost: manualPasswordTarget.host,
      });
      setPasswordError((error as Error).message);
    } finally {
      setManualBusy(false);
    }
  };

  if (!shouldOffer) return <LazyFirstLaunchSetupHint />;

  // The two titles stay symmetric on the noun and drop "system", which said
  // nothing the reader needed and wrapped to two lines on the compact profile.
  // With candidates the dialog is a chooser — every row carries Save and Use — so
  // the title names the action rather than reporting a count.
  const stopped = !hasCandidates && deviceDiscovery.phase === "error";
  const unfinished = !hasCandidates && !stopped && deviceDiscovery.incomplete;
  const dialogTitle = hasCandidates
    ? "Choose your C64"
    : stopped
      ? surfaceCopy.picker.stoppedTitle
      : unfinished
        ? surfaceCopy.picker.incompleteTitle
        : "No C64 found";
  const dialogDescription = hasCandidates
    ? "Choose one to control now, save one for later, or enter an address manually in Settings."
    : stopped
      ? surfaceCopy.picker.stoppedDescription
      : unfinished
        ? surfaceCopy.picker.incompleteDescription
        : surfaceCopy.picker.noneDescription;
  // The form a person is typing into is never taken away by an answer or an error of the search.
  const manualFormShown =
    !hasCandidates || manualEngaged || addressFieldInUse || manualHostInput !== "" || manualPasswordTarget !== null;
  const passwordPanelOpen = Boolean(passwordIntent || manualPasswordTarget);
  const passwordPlaceholder = manualPasswordTarget
    ? manualPasswordTarget.host
    : passwordIntent
      ? formatDiscoveredDeviceTitle(passwordIntent.candidate)
      : "";
  const passwordConfirmLabel = manualPasswordTarget
    ? "Connect"
    : passwordIntent?.action === "save"
      ? "Save device"
      : "Use device";

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) dismissCurrentDiscovery();
      }}
    >
      <DialogContent closeTestId="startup-device-discovery-close" surface="list-browser">
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription>{dialogDescription}</DialogDescription>
        </DialogHeader>

        <div
          className={cn(
            "max-h-[min(26rem,60vh)] space-y-3 overflow-y-auto px-4 py-3 sm:px-6",
            holdListHeight && hasCandidates && !manualFormShown && "h-[min(26rem,60vh)]",
          )}
          data-testid="startup-device-discovery-body"
        >
          {manualFormShown ? (
            <form
              id={MANUAL_FORM_ID}
              className="space-y-3"
              data-testid="startup-manual-device-panel"
              onSubmit={(event) => {
                event.preventDefault();
                void handleManualConnect();
              }}
            >
              <div className="space-y-2">
                <Label htmlFor="startup-manual-device-host" className="text-sm">
                  Your C64's name or address
                </Label>
                <Input
                  id="startup-manual-device-host"
                  value={manualHostInput}
                  onChange={(event) => {
                    const nextHostInput = event.target.value;
                    setManualHostInput(nextHostInput);
                    setManualError(null);
                    if (
                      manualPasswordTarget &&
                      normalizeHostKey(manualPasswordTarget.host) !== normalizeHostKey(nextHostInput)
                    ) {
                      setManualPasswordTarget(null);
                      setPasswordInput("");
                      setPasswordError(null);
                    }
                  }}
                  autoFocus={!passwordPanelOpen}
                  onPointerDown={() => setAddressFieldInUse(true)}
                  onCompositionStart={() => setAddressFieldInUse(true)}
                  onBlur={(event) => {
                    if (event.currentTarget.value === "") setAddressFieldInUse(false);
                  }}
                  placeholder="c64u or 192.168.1.64"
                  readOnly={manualBusy}
                  aria-busy={manualBusy || undefined}
                  data-testid="startup-manual-device-host-input"
                  data-t9-mode="hostname"
                  aria-invalid={manualError ? true : undefined}
                  aria-describedby={manualError ? "startup-manual-device-error" : "startup-manual-device-help"}
                />
                {manualError ? (
                  <p id="startup-manual-device-error" className="text-xs text-destructive" role="alert">
                    {manualError}
                  </p>
                ) : (
                  <p id="startup-manual-device-help" className="text-xs text-muted-foreground">
                    Use the name or address shown in your C64's network menu.
                  </p>
                )}
              </div>
              {hasCandidates || !searchSupported ? null : (
                <SearchNetworkAction
                  onSearch={searchThisNetwork}
                  running={searchingNetwork}
                  testIdPrefix="startup"
                  disabled={manualBusy}
                />
              )}
              <LazyConnectedHelpCard
                testIdPrefix="startup"
                fallback="c64-not-answering"
                retry={manualHostInput.trim() ? handleManualConnect : undefined}
                enterAddress={() => {
                  setAddressFieldInUse(true);
                  focusManualHostField();
                }}
              />
            </form>
          ) : null}
          {hasCandidates ? (
            <div className="space-y-2" data-testid="startup-device-discovery-list">
              {candidates.map((candidate) => {
                const saved = Boolean(candidate.alreadySavedDeviceId) || savedCandidateIds.has(candidate.id);
                const busy = busyCandidateId === candidate.id;
                return (
                  <div
                    key={candidate.id}
                    className="flex flex-col gap-3 rounded-lg border border-border/70 px-3 py-3 sm:flex-row sm:items-center sm:justify-between"
                    data-testid={`startup-discovered-device-${candidate.id}`}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {formatDiscoveredDeviceTitle(candidate)}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {formatDiscoveredDeviceSubtitle(candidate)}
                      </p>
                      {candidate.requiresPassword ? (
                        <p className="text-xs text-muted-foreground">Password required</p>
                      ) : null}
                      {saved ? <p className="text-xs text-muted-foreground">Already saved</p> : null}
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleSaveCandidate(candidate)}
                        disabled={saved || Boolean(busyCandidateId)}
                        data-testid={`startup-save-discovered-device-${candidate.id}`}
                      >
                        {saved ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                        {saved ? "Saved" : "Save"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void handleUseCandidate(candidate)}
                        disabled={Boolean(busyCandidateId)}
                        data-testid={`startup-use-discovered-device-${candidate.id}`}
                      >
                        <Wifi className={busy ? "h-4 w-4 animate-pulse" : "h-4 w-4"} />
                        {busy ? "Connecting" : "Use"}
                      </Button>
                    </div>
                  </div>
                );
              })}
              {deviceDiscovery.phase === "scanning" ? (
                <p className="text-sm text-muted-foreground" data-testid="startup-device-discovery-searching">
                  Still searching. More C64s are added below.
                </p>
              ) : null}
              {deviceDiscovery.phase === "error" ? (
                <p className="text-sm text-muted-foreground" data-testid="startup-device-discovery-stopped">
                  The search stopped early. Search again to look for more C64s.
                </p>
              ) : null}
            </div>
          ) : null}
          {hasCandidates ? (
            <div className="space-y-2" data-testid="startup-device-discovery-actions">
              {!manualFormShown ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => {
                    setManualEngaged(true);
                    setAddressFieldInUse(true);
                  }}
                  data-testid="startup-enter-address"
                >
                  {surfaceCopy.picker.enterAddress}
                </Button>
              ) : null}
              {searchSupported ? (
                <SearchNetworkAction onSearch={searchThisNetwork} running={searchingNetwork} testIdPrefix="startup" />
              ) : null}
            </div>
          ) : null}
        </div>

        {passwordPanelOpen ? (
          <div className="border-t border-border/70 px-4 py-3 sm:px-6" data-testid="startup-device-password-panel">
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                void handleConfirmPassword();
              }}
            >
              <Label htmlFor="startup-device-password" className="text-sm">
                Network password
              </Label>
              <Input
                id="startup-device-password"
                type="password"
                autoFocus
                value={passwordInput}
                onChange={(event) => {
                  setPasswordInput(event.target.value);
                  setPasswordError(null);
                }}
                placeholder={passwordPlaceholder}
                readOnly={manualBusy}
                data-testid="startup-device-password-input"
                aria-invalid={passwordError ? true : undefined}
                aria-describedby={passwordError ? "startup-device-password-error" : "startup-device-password-help"}
              />
              {passwordError ? (
                <p id="startup-device-password-error" className="text-xs text-destructive" role="alert">
                  {passwordError}
                </p>
              ) : (
                <p id="startup-device-password-help" className="text-xs text-muted-foreground">
                  {surfaceCopy.picker.passwordHelp}
                </p>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setPasswordIntent(null);
                    setManualPasswordTarget(null);
                    setPasswordInput("");
                    setPasswordError(null);
                  }}
                  disabled={Boolean(busyCandidateId) || manualBusy}
                  data-testid="startup-device-password-cancel"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={Boolean(busyCandidateId) || manualBusy}
                  data-testid="startup-device-password-confirm"
                >
                  {manualPasswordTarget ? (
                    <KeyRound className={manualBusy ? "h-4 w-4 animate-pulse" : "h-4 w-4"} />
                  ) : null}
                  {manualBusy ? "Connecting" : passwordConfirmLabel}
                </Button>
              </div>
            </form>
          </div>
        ) : null}

        <DialogFooter className="px-4 pt-3">
          {/* Connect lives in the footer, not inside the form it submits. The footer sits outside
              that form's scroll container, so the dialog's primary action cannot be pushed below
              the fold on a short viewport, and it sits beside "Not now" where the focus ring
              already reaches. `form=` keeps it a submit for the panel above. On a 427x320 handset
              in landscape it was off screen and unreachable by keypad entirely - see
              docs/testing/agentic-tests/full-cta-coverage/defects/S2-GAMEMODE-HANDSET-LANDSCAPE-CONNECT-UNREACHABLE.md */}
          {manualFormShown && !manualPasswordTarget ? (
            <Button
              type="submit"
              form={MANUAL_FORM_ID}
              disabled={manualBusy}
              id="startup-manual-device-connect"
              data-testid="startup-manual-device-connect"
            >
              <Wifi className={manualBusy ? "h-4 w-4 animate-pulse" : "h-4 w-4"} />
              {manualBusy ? "Checking" : "Connect"}
            </Button>
          ) : null}
          {hasCandidates ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                dismissCurrentDiscovery();
                navigate("/settings");
              }}
              data-testid="startup-device-discovery-open-settings"
            >
              <Settings className="h-4 w-4" />
              Settings
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            onClick={dismissCurrentDiscovery}
            data-testid="startup-device-discovery-dismiss"
          >
            Not now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
