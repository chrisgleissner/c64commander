/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { WelcomeAnotherStep } from "@/components/welcome/WelcomeAnotherStep";
import { WelcomeChooseStep } from "@/components/welcome/WelcomeChooseStep";
import { WelcomeConnectStep } from "@/components/welcome/WelcomeConnectStep";
import { WelcomeConnectedStep } from "@/components/welcome/WelcomeConnectedStep";
import { WelcomePanel } from "@/components/welcome/WelcomePanel";
import { variant } from "@/generated/variant";
import { useAutoConnect } from "@/hooks/useAutoConnect";
import { useCandidateInteraction, useCandidateInteractionVersion } from "@/hooks/useCandidateInteraction";
import { isCandidateInteractionActive } from "@/lib/deviceDiscovery/candidateInteraction";
import { useAutoConnectPending } from "@/hooks/useAutoConnectPending";
import { useAppMode } from "@/lib/appMode/appModeStore";
import { useConnectDiscoveredDevice } from "@/hooks/useConnectDiscoveredDevice";
import { useOwnedAttempt } from "@/hooks/useOwnedAttempt";
import { useConnectionProbeState } from "@/hooks/useConnectionState";
import { useScreenWakeLock } from "@/hooks/useScreenWakeLock";
import { useWelcomeConnectWatch } from "@/hooks/useSetupWatch";
import { useWelcomeConnectCheck } from "@/hooks/useWelcomeConnectCheck";
import { useWelcomeFoundDevices } from "@/hooks/useWelcomeFoundDevices";
import { useCheckedHostSave } from "@/hooks/useCheckedHostSave";
import {
  abandonAutoConnect,
  isAutomaticConnectionBlocked,
  soleCandidateToAutoConnect,
} from "@/lib/connection/autoConnectSingle";
import { recordManualHost } from "@/lib/connection/connectionHelpState";
import type { HostSaveOptions } from "@/lib/connection/checkedHostSave";
import { describeHostSaveFailure } from "@/lib/connection/hostSaveMessages";
import { liveViewRequirements } from "@/lib/connection/liveViewRequirements";
import { getConfiguredHost } from "@/lib/connection/hostEdit";
import {
  acknowledgeDeviceDiscoveryResults,
  networkSearchAvailable,
  searchNetworkAddresses,
  startDeviceDiscovery,
} from "@/lib/deviceDiscovery/discoveryManager";
import { appDeviceName } from "@/lib/docs/deviceNames";
import { addErrorLog } from "@/lib/logging";
import {
  chooseDemo,
  chooseSidPlayer,
  finishWelcome,
  leaveSidPlayer,
  leaveStartupModeForConnectedC64,
  leaveWelcome,
  undoChoice,
} from "@/lib/welcome/welcomeActions";
import type { HomeNetworkAnswer } from "@/lib/welcome/homeNetworkHelp";
import { welcomeCopy } from "@/lib/welcome/welcomeCopy";
import {
  deviceNameOf,
  findWelcomeDeviceForHost,
  supportsLiveView,
  type WelcomeFoundDevice,
  withoutConnectedDevice,
} from "@/lib/welcome/welcomeDevice";
import {
  backActionOf,
  choiceOfStep,
  firstStepOf,
  isSinglePath,
  resolveStep,
  stepBefore,
  stepCountOf,
  stepForChoice,
  stepNumber,
  type WelcomeStep,
} from "@/lib/welcome/welcomeFlow";
import { getWelcomeMode, recordWelcomeChoice } from "@/lib/welcome/welcomeSession";
import type { WelcomeChoice } from "@/lib/welcome/welcomeState";

const identityOf = (info: { unique_id?: string; hostname?: string; product?: string } | null | undefined) =>
  info ? `${info.unique_id ?? ""}|${info.hostname ?? ""}|${info.product ?? ""}` : null;

export const CONNECT_STEP_SCREEN_AWAKE_MAX_MS = 10 * 60 * 1000;
const PLAY_PATH = "/play";
const HOME_PATH = "/";

/**
 * The welcome: on a new installation a greeting, one question and the screen for the answer, before the tour.
 * On an updated installation that never connected, only the connect screen and its confirmation.
 */
export default function WelcomeFlow() {
  const navigate = useNavigate();
  const [mode] = useState(getWelcomeMode);
  const singlePath = isSinglePath(mode);
  const connection = useConnectionProbeState();
  const copy = useMemo(() => welcomeCopy(variant.appId, variant.displayName), []);
  const [step, setStep] = useState<WelcomeStep>(() => firstStepOf(mode));
  const [selected, setSelected] = useState<WelcomeChoice | null>(null);
  const [addressOpen, setAddressOpen] = useState(false);
  const [networkAnswer, setNetworkAnswer] = useState<HomeNetworkAnswer | null>(null);
  const [searchingForAnother, setSearchingForAnother] = useState(false);
  const [searchingNetwork, setSearchingNetwork] = useState(false);
  const identityWhenSearchStarted = useRef<string | null>(null);
  const applying = useRef(false);
  const triedByName = useRef(new Set<string>());

  const connected = connection.state === "REAL_CONNECTED";
  const shown = resolveStep(step, connected, mode, searchingForAnother);
  const sidPlayerOn = useAppMode() === "sid-player";
  const sidPlayerGate = shown === "connect" && mode === "manual" && sidPlayerOn;
  const {
    devices: foundDevices,
    searching,
    phase: discoveryPhase,
    incomplete: searchIncomplete,
    sweeping,
  } = useWelcomeFoundDevices();
  const foundCandidates = useMemo(() => foundDevices.flatMap((device) => device.candidate ?? []), [foundDevices]);
  const check = useWelcomeConnectCheck();
  const foundDeviceAttempt = useOwnedAttempt();
  const userIsEnteringAnAddress = addressOpen || check.phase === "checking";
  useCandidateInteraction("welcome-address", userIsEnteringAnAddress);
  const autoConnecting =
    useAutoConnectPending(foundCandidates, discoveryPhase) &&
    shown === "connect" &&
    !sidPlayerGate &&
    !userIsEnteringAnAddress;
  const connectedInfo = connected ? connection.deviceInfo : null;
  const connectedHost = getConfiguredHost();
  const devices = useMemo(
    () =>
      autoConnecting
        ? []
        : shown === "another"
          ? withoutConnectedDevice(
              foundDevices.filter((device) => device.candidate !== null),
              connectedInfo,
              connectedHost,
            )
          : foundDevices,
    [autoConnecting, connectedHost, connectedInfo, foundDevices, shown],
  );
  const autoConnect = useAutoConnect();
  const onlyCandidate = autoConnecting ? soleCandidateToAutoConnect(foundCandidates, discoveryPhase) : null;
  const autoConnectReady = onlyCandidate !== null && connection.state === "OFFLINE_NO_DEMO";
  useEffect(() => {
    if (autoConnectReady) autoConnect(onlyCandidate);
  }, [autoConnect, autoConnectReady, onlyCandidate]);
  const checkHostSave = useCheckedHostSave();
  const choosingDevice = shown === "connect" && !sidPlayerGate && devices.length > 0;
  const configuredHost = getConfiguredHost();
  useWelcomeConnectWatch(shown === "connect" && !sidPlayerGate, configuredHost, choosingDevice);
  useScreenWakeLock(shown === "connect" && !sidPlayerGate, CONNECT_STEP_SCREEN_AWAKE_MAX_MS);

  const goToConnect = useCallback(() => {
    recordWelcomeChoice("c64");
    setSelected("c64");
    setStep("connect");
  }, []);
  const { busyCandidateId, connectCandidate } = useConnectDiscoveredDevice(
    useCallback(() => {
      acknowledgeDeviceDiscoveryResults();
      setSearchingForAnother(false);
      if (step === "choose") goToConnect();
    }, [goToConnect, step]),
  );

  const connectedIdentity = connected ? identityOf(connection.deviceInfo) : null;
  useEffect(() => {
    if (searchingForAnother && connectedIdentity !== null && connectedIdentity !== identityWhenSearchStarted.current) {
      setSearchingForAnother(false);
    }
  }, [connectedIdentity, searchingForAnother]);

  const endConnectionAttempts = useCallback(() => {
    check.cancel();
    foundDeviceAttempt.cancel();
    abandonAutoConnect();
  }, [check, foundDeviceAttempt]);

  const wasConnected = useRef(connected);
  useEffect(() => {
    if (mode === "manual" && connected && !wasConnected.current) leaveStartupModeForConnectedC64();
    wasConnected.current = connected;
  }, [connected, mode]);

  const searchAgain = useCallback(() => {
    searchNetworkAddresses("settings").catch((error: unknown) => {
      addErrorLog("Welcome could not search for another C64", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    });
  }, []);
  const searchThisNetwork = useCallback(() => {
    setSearchingNetwork(true);
    searchNetworkAddresses("settings")
      .catch((error: unknown) => {
        addErrorLog("Welcome could not search this network", {
          error: (error as Error)?.message ?? String(error),
          stack: (error as Error)?.stack,
        });
      })
      .finally(() => setSearchingNetwork(false));
  }, []);
  const startSearchingForAnother = () => {
    identityWhenSearchStarted.current = connectedIdentity;
    setSearchingForAnother(true);
    startDeviceDiscovery({ trigger: "settings" }).catch((error: unknown) => {
      addErrorLog("Welcome could not search for another C64", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    });
  };

  const interactionVersion = useCandidateInteractionVersion();
  useEffect(() => {
    if (!choosingDevice || addressOpen || busyCandidateId !== null || discoveryPhase !== "complete") return;
    if (isCandidateInteractionActive()) return;
    const match = findWelcomeDeviceForHost(devices, configuredHost);
    if (!match || triedByName.current.has(match.id) || isAutomaticConnectionBlocked(match)) return;
    triedByName.current.add(match.id);
    void connectCandidate(match, undefined, foundDeviceAttempt.begin());
  }, [
    addressOpen,
    busyCandidateId,
    choosingDevice,
    configuredHost,
    connectCandidate,
    devices,
    discoveryPhase,
    foundDeviceAttempt,
    interactionVersion,
  ]);

  const useFoundDevice = (device: WelcomeFoundDevice, password?: string) => {
    if (device.candidate === null) {
      goToConnect();
      return;
    }
    endConnectionAttempts();
    void connectCandidate(device.candidate, password, foundDeviceAttempt.begin());
  };

  const choose = async (choice: WelcomeChoice) => {
    if (applying.current) return;
    endConnectionAttempts();
    applying.current = true;
    setSelected(choice);
    try {
      if (choice === "c64") goToConnect();
      else if (choice === "sid-player") {
        await chooseSidPlayer();
        navigate(PLAY_PATH);
        setStep(stepForChoice(choice));
      } else {
        await chooseDemo();
        setStep(stepForChoice(choice));
      }
    } catch (error) {
      addErrorLog("Welcome could not apply the start choice", {
        choice,
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    } finally {
      applying.current = false;
    }
  };

  const onSkip = () => {
    if (applying.current) return;
    endConnectionAttempts();
    if (mode === "manual") {
      void leaveWelcome(mode);
      return;
    }
    applying.current = true;
    void leaveWelcome(mode).catch((error: unknown) => {
      addErrorLog("Welcome could not switch to offline mode", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    });
    navigate(HOME_PATH, { replace: true });
  };

  const goBack = async () => {
    if (applying.current) return;
    endConnectionAttempts();
    if (mode === "manual") {
      if (addressOpen) setAddressOpen(false);
      else if (searchingForAnother) setSearchingForAnother(false);
      else onSkip();
      return;
    }
    if (singlePath) {
      setAddressOpen(false);
      return;
    }
    if (step === "intro") return;
    const leaving = choiceOfStep(shown);
    setAddressOpen(false);
    setStep(stepBefore(step));
    applying.current = true;
    try {
      await undoChoice(leaving);
      if (leaving === "sid-player") navigate(HOME_PATH);
    } catch (error) {
      addErrorLog("Welcome could not undo the start choice", {
        choice: leaving,
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    } finally {
      applying.current = false;
    }
  };

  const connectAddress = (input: string, asNewDevice = false) => {
    const options: HostSaveOptions = asNewDevice ? { trigger: "manual", asNewDevice } : { trigger: "manual" };
    endConnectionAttempts();
    void check.run(async (signal) => {
      const outcome = await checkHostSave(input, getConfiguredHost(), { ...options, signal });
      if (outcome.status === "cancelled" || signal.aborted) return null;
      const failure = describeHostSaveFailure(outcome);
      recordManualHost(failure === null ? null : outcome.host);
      if (failure === null) acknowledgeDeviceDiscoveryResults();
      return failure;
    });
  };
  useEffect(() => () => recordManualHost(null), []);
  useEffect(() => {
    if (connected) recordManualHost(null);
  }, [connected]);

  const phone = appDeviceName(variant.appId);
  const info = connection.state === "REAL_CONNECTED" ? connection.deviceInfo : null;
  const openAddress = () => setAddressOpen(true);
  const closeAddress = () => {
    endConnectionAttempts();
    setAddressOpen(false);
  };
  const leaveSidPlayerAndConnect = async () => {
    if (applying.current) return;
    applying.current = true;
    try {
      await leaveSidPlayer();
    } catch (error) {
      addErrorLog("Welcome could not leave SID Player", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
    } finally {
      applying.current = false;
    }
  };
  const onPrimary = () => {
    if (sidPlayerGate) void leaveSidPlayerAndConnect();
    else if (shown === "current") startSearchingForAnother();
    else if (shown === "another") openAddress();
    else if (shown === "intro") setStep("choose");
    else if (shown === "choose") {
      if (selected) void choose(selected);
    } else if (choosingDevice) openAddress();
    else if (shown === "connect") void check.tryAgain();
    else {
      finishWelcome(mode);
      if (mode === "update") navigate(HOME_PATH, { replace: true });
    }
  };

  const primaryLabel = sidPlayerGate
    ? copy.sidPlayerOn.leave
    : shown === "current"
      ? copy.another.title
      : shown === "another"
        ? copy.connect.enterAddress
        : shown === "connect"
          ? choosingDevice
            ? copy.connect.enterAddress
            : copy.connect.retry
          : singlePath
            ? copy.footer.done
            : copy.footer.next;

  const title = sidPlayerGate
    ? copy.sidPlayerOn.title
    : shown === "intro"
      ? copy.intro.title
      : shown === "choose"
        ? copy.choose.title
        : shown === "connect"
          ? mode === "update"
            ? copy.connect.titleOnUpdate
            : copy.connect.title
          : shown === "connected" || shown === "current"
            ? copy.connected.title(deviceNameOf(info))
            : shown === "another"
              ? copy.another.title
              : shown === "sid-player"
                ? copy.sidPlayer.title
                : copy.demo.title;

  return (
    <WelcomePanel
      step={shown}
      title={title}
      stepNumber={stepNumber(shown, mode)}
      stepCount={stepCountOf(mode)}
      backAction={backActionOf(shown, mode, addressOpen)}
      onEscape={() => void goBack()}
      footerStatus={
        (shown === "connect" && !sidPlayerGate && (!choosingDevice || check.message !== null)) ||
        shown === "another" ? (
          <div role="status" data-testid="welcome-connect-status">
            {check.phase !== "idle" ? (
              <p className="rounded-md bg-muted px-2 py-1 text-sm" data-testid="welcome-connect-result">
                {check.phase === "checking" ? copy.connect.checking : (check.message ?? copy.connect.stillNoAnswer)}
              </p>
            ) : null}
          </div>
        ) : null
      }
      footer={{
        onSkip,
        skipLabel: mode === "manual" ? copy.footer.close : copy.footer.skip,
        onBack: () => void goBack(),
        backDisabled: mode === "update" ? !addressOpen : shown === "intro",
        backHidden: mode === "manual" && shown !== "another" && !addressOpen,
        primaryLabel,
        primaryVariant: choosingDevice ? "outline" : "default",
        onPrimary,
        primaryDisabled:
          (shown === "choose" && selected === null) || ((choosingDevice || shown === "another") && addressOpen),
      }}
    >
      {shown === "intro" ? (
        <div className="flex flex-col items-center gap-4 py-4 text-center">
          <img src={variant.assets.public.homeLogoPng} alt="" className="h-auto w-32 max-w-full" />
          <p className="max-w-xs text-base" data-guided-type="body" data-testid="welcome-intro-body">
            {copy.intro.body}
          </p>
        </div>
      ) : null}
      {shown === "choose" ? (
        <WelcomeChooseStep
          copy={copy.choose}
          selected={selected}
          searching={searching}
          found={devices}
          busyDeviceId={busyCandidateId}
          onChoose={(choice) => void choose(choice)}
          onUseFound={useFoundDevice}
        />
      ) : null}
      {sidPlayerGate ? (
        <p className="text-base" data-guided-type="body" data-testid="welcome-sid-player-gate">
          {copy.sidPlayerOn.body}
        </p>
      ) : null}
      {shown === "connect" && !sidPlayerGate ? (
        <WelcomeConnectStep
          copy={copy.connect}
          variantId={variant.appId}
          networkAnswer={networkAnswer}
          onNetworkAnswer={setNetworkAnswer}
          foundCopy={copy.choose.found}
          found={devices}
          busyDeviceId={busyCandidateId}
          addressOpen={addressOpen}
          addressInitialValue={getConfiguredHost()}
          onOpenAddress={openAddress}
          onCloseAddress={closeAddress}
          onConnectAddress={connectAddress}
          onUseFound={useFoundDevice}
          networkSearch={{
            supported: networkSearchAvailable(),
            running: searchingNetwork || sweeping,
            onSearch: searchThisNetwork,
          }}
        />
      ) : null}
      {shown === "another" ? (
        <WelcomeAnotherStep
          copy={copy.another}
          connectCopy={copy.connect}
          foundCopy={copy.choose.found}
          found={devices}
          searching={searching}
          sweeping={sweeping}
          searchSupported={networkSearchAvailable()}
          incomplete={searchIncomplete}
          busyDeviceId={busyCandidateId}
          addressOpen={addressOpen}
          addressInitialValue=""
          onSearchAgain={searchAgain}
          onCloseAddress={closeAddress}
          onConnectAddress={(input) => connectAddress(input, true)}
          onUseFound={useFoundDevice}
        />
      ) : null}
      {shown === "connected" || shown === "current" ? (
        <WelcomeConnectedStep
          body={copy.connected.body}
          liveViewHeading={copy.connected.liveViewHeading}
          liveViewRequirements={supportsLiveView(info) ? liveViewRequirements(phone) : []}
        />
      ) : null}
      {shown === "sid-player" ? (
        <p className="text-base" data-guided-type="body" data-testid="welcome-sid-player-body">
          {copy.sidPlayer.body}
        </p>
      ) : null}
      {shown === "demo" ? (
        <p className="text-base" data-guided-type="body" data-testid="welcome-demo-body">
          {copy.demo.body}
        </p>
      ) : null}
    </WelcomePanel>
  );
}
