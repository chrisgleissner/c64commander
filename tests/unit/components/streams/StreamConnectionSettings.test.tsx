/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ applyLinkMode: vi.fn(), applyWifiOptions: vi.fn() }));
const reportUserError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/streams/avMirrorSession", () => ({ avMirrorSession: session }));
vi.mock("@/lib/uiErrors", () => ({ reportUserError }));
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (value: string) => void;
    children: React.ReactNode;
  }) => (
    <select value={value} onChange={(event) => onValueChange(event.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}));

import { StreamConnectionSettings } from "@/components/streams/StreamConnectionSettings";
import { loadStreamLinkMode, loadWifiStreamOptions, saveStreamLinkMode } from "@/lib/config/streamLinkSettings";

const show = (props: { picture?: boolean; sound?: boolean } = {}) =>
  render(<StreamConnectionSettings idPrefix="test" label="Connection for Live View" picture sound {...props} />);
const choiceWith = (option: string) => screen.getByRole("option", { name: option }).closest("select")!;
const choose = (option: string) => {
  const select = choiceWith(option);
  const value = (screen.getByRole("option", { name: option }) as HTMLOptionElement).value;
  fireEvent.change(select, { target: { value } });
};

beforeEach(() => {
  localStorage.clear();
  session.applyLinkMode.mockReset().mockResolvedValue(undefined);
  session.applyWifiOptions.mockReset().mockResolvedValue(undefined);
  reportUserError.mockReset();
});

describe("StreamConnectionSettings", () => {
  it("starts with Automatic and offers Ethernet and Wi-Fi by name", () => {
    show();
    const options = [...choiceWith("Ethernet").querySelectorAll("option")];
    expect(options.map((option) => option.textContent)).toEqual(["Automatic", "Ethernet", "Wi-Fi"]);
    expect(choiceWith("Ethernet")).toHaveValue("auto");
  });

  it("stores the connection and moves running streams to it", () => {
    show();
    choose("Wi-Fi");
    expect(loadStreamLinkMode()).toBe("wifi");
    expect(session.applyLinkMode).toHaveBeenCalledTimes(1);
  });

  it("hides the Wi-Fi options when only Ethernet is used", () => {
    show();
    expect(screen.getByText("Pictures over Wi-Fi")).toBeInTheDocument();
    choose("Ethernet");
    expect(screen.queryByText("Pictures over Wi-Fi")).not.toBeInTheDocument();
    expect(screen.queryByText("Sound over Wi-Fi")).not.toBeInTheDocument();
  });

  it("stores each option and applies it to the stream it belongs to", () => {
    show();
    choose("Every 2nd picture");
    fireEvent.click(screen.getByTestId("test-wifi-palette"));
    choose("Mono");
    choose("24 kHz, less data");
    expect(loadWifiStreamOptions()).toEqual({
      channelMode: "mono",
      sampleRate: 24000,
      frameInterval: 2,
      palette: true,
    });
    expect(session.applyWifiOptions.mock.calls).toEqual([["video"], ["video"], ["audio"], ["audio"]]);
  });

  it("shows only the options of the streams that are switched on", () => {
    show({ picture: false });
    expect(screen.queryByText("Pictures over Wi-Fi")).not.toBeInTheDocument();
    expect(screen.getByText("Sound over Wi-Fi")).toBeInTheDocument();
  });

  it("follows a change that was made elsewhere", async () => {
    show();
    saveStreamLinkMode("wifi");
    await waitFor(() => expect(choiceWith("Ethernet")).toHaveValue("wifi"));
  });

  it("tells the user when a running stream could not follow", async () => {
    session.applyLinkMode.mockRejectedValue(new Error("refused"));
    show();
    choose("Wi-Fi");
    await waitFor(() => expect(reportUserError).toHaveBeenCalledTimes(1));
    expect(reportUserError.mock.calls[0][0].description).toMatch(/start it again/);
  });
});
