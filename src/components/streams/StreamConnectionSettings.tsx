/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useEffect, useState } from "react";
import { HelperText } from "@/components/ui/HelperText";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  STREAM_LINK_MODES,
  WIFI_CHANNEL_MODES,
  WIFI_FRAME_INTERVALS,
  WIFI_SAMPLE_RATES,
  loadStreamLinkMode,
  loadWifiStreamOptions,
  saveStreamLinkMode,
  saveWifiStreamOptions,
  type WifiChannelMode,
  type WifiSampleRate,
  type WifiStreamOptions,
} from "@/lib/config/streamLinkSettings";
import { reportUserError } from "@/lib/uiErrors";
import { avMirrorSession } from "@/lib/streams/avMirrorSession";
import { STREAM_LINK_LABELS, type StreamLinkMode } from "@/lib/streams/streamLink";

const LINK_MODE_LABELS: Record<StreamLinkMode, string> = { auto: "Automatic", ...STREAM_LINK_LABELS };
const CHANNEL_MODE_LABELS: Record<WifiChannelMode, string> = { auto: "Automatic", stereo: "Stereo", mono: "Mono" };
const SAMPLE_RATE_LABELS: Record<WifiSampleRate, string> = {
  48000: "48 kHz, full sound",
  24000: "24 kHz, less data",
};

const pictureRateLabel = (interval: number): string => {
  if (interval === 1) return "Every picture";
  if (interval === 2) return "Every 2nd picture";
  if (interval === 3) return "Every 3rd picture";
  return `Every ${interval}th picture`;
};

interface ChoiceProps<T extends string | number> {
  id: string;
  label: string;
  help: string;
  value: T;
  values: readonly T[];
  labelOf: (value: T) => string;
  onChange: (value: T) => void;
}

function Choice<T extends string | number>({ id, label, help, value, values, labelOf, onChange }: ChoiceProps<T>) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-sm">
        {label}
      </Label>
      <Select
        value={String(value)}
        onValueChange={(next) => {
          const chosen = values.find((candidate) => String(candidate) === next);
          if (chosen !== undefined) onChange(chosen);
        }}
      >
        <SelectTrigger id={id} data-testid={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {values.map((candidate) => (
            <SelectItem key={candidate} value={String(candidate)}>
              {labelOf(candidate)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <HelperText>{help}</HelperText>
    </div>
  );
}

const useStoredConnection = () => {
  const [stored, setStored] = useState(() => ({ mode: loadStreamLinkMode(), options: loadWifiStreamOptions() }));
  const reload = useCallback(() => setStored({ mode: loadStreamLinkMode(), options: loadWifiStreamOptions() }), []);
  useEffect(() => {
    window.addEventListener("c64u-app-settings-updated", reload);
    return () => window.removeEventListener("c64u-app-settings-updated", reload);
  }, [reload]);
  return stored;
};

const applyToRunningStreams = (apply: () => Promise<void>) => {
  apply().catch((error: unknown) =>
    reportUserError({
      operation: "STREAM_LINK_APPLY",
      title: "Live View could not use the new setting",
      description: "Stop Live View and start it again.",
      error,
    }),
  );
};

export interface StreamConnectionSettingsProps {
  /** Prefix of the ids, because the settings and the Streams card show the same fields. */
  idPrefix: string;
  label: string;
  picture: boolean;
  sound: boolean;
}

/**
 * Which way the C64 sends its picture and sound, and in which form over Wi-Fi. One choice for the whole app: a change
 * reaches Live View at once and counts for the next start of a stream to another address.
 */
export function StreamConnectionSettings({ idPrefix, label, picture, sound }: StreamConnectionSettingsProps) {
  const { mode, options } = useStoredConnection();
  const change = (stream: "audio" | "video", patch: Partial<WifiStreamOptions>) => {
    saveWifiStreamOptions({ ...options, ...patch });
    applyToRunningStreams(() => avMirrorSession.applyWifiOptions(stream));
  };

  return (
    <div className="space-y-3" data-testid={`${idPrefix}-connection`}>
      <Choice
        id={`${idPrefix}-link`}
        label={label}
        help="Automatic uses the Ethernet cable of your C64 when it has one, and Wi-Fi otherwise. Wi-Fi needs C64 firmware that can stream over it."
        value={mode}
        values={STREAM_LINK_MODES}
        labelOf={(value) => LINK_MODE_LABELS[value]}
        onChange={(value) => {
          saveStreamLinkMode(value);
          applyToRunningStreams(() => avMirrorSession.applyLinkMode());
        }}
      />
      {mode !== "ethernet" && picture && (
        <>
          <Choice
            id={`${idPrefix}-wifi-frame-interval`}
            label="Pictures over Wi-Fi"
            help="Fewer pictures leave more room for the sound on a weak Wi-Fi."
            value={options.frameInterval}
            values={WIFI_FRAME_INTERVALS}
            labelOf={pictureRateLabel}
            onChange={(frameInterval) => change("video", { frameInterval })}
          />
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="min-w-0">
              <Label htmlFor={`${idPrefix}-wifi-palette`} className="flex min-h-11 items-center font-medium">
                Send the C64&apos;s colors over Wi-Fi
              </Label>
              <HelperText>
                When you change the colors on the C64, Live View changes with them right away. This works only while
                Screen colors is set to Follow the C64.
              </HelperText>
            </div>
            <Switch
              id={`${idPrefix}-wifi-palette`}
              data-testid={`${idPrefix}-wifi-palette`}
              checked={options.palette}
              onCheckedChange={(checked) => change("video", { palette: checked === true })}
            />
          </div>
        </>
      )}
      {mode !== "ethernet" && sound && (
        <>
          <Choice
            id={`${idPrefix}-wifi-channel-mode`}
            label="Sound over Wi-Fi"
            help="Mono sends left and right as one and needs less data. Automatic uses Mono while both are the same, and Stereo otherwise."
            value={options.channelMode}
            values={WIFI_CHANNEL_MODES}
            labelOf={(value) => CHANNEL_MODE_LABELS[value]}
            onChange={(channelMode) => change("audio", { channelMode })}
          />
          <Choice
            id={`${idPrefix}-wifi-sample-rate`}
            label="Sound quality over Wi-Fi"
            help="24 kHz sounds a little duller and leaves more room for the picture on a weak Wi-Fi."
            value={options.sampleRate}
            values={WIFI_SAMPLE_RATES}
            labelOf={(value) => SAMPLE_RATE_LABELS[value]}
            onChange={(sampleRate) => change("audio", { sampleRate })}
          />
        </>
      )}
    </div>
  );
}
