/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ConnectionHelpCard } from "@/components/connection/ConnectionHelpCard";
import { getConnectionHelpCopy, type ConnectionHelpCopy } from "@/lib/connection/connectionHelpCopy";
import { SETUP_WATCH_WAITING } from "@/lib/connection/connectionHelpActionMessages";
import type { SituationId } from "@/lib/connection/connectionHelp";

const copyFor = (id: SituationId, family?: "c64u" | "u64" | "u2"): ConnectionHelpCopy =>
  getConnectionHelpCopy(id, { variant: "c64commander", platform: "android", family });

const renderCard = (id: SituationId, props: Partial<React.ComponentProps<typeof ConnectionHelpCard>> = {}) => {
  const onAction = vi.fn();
  render(<ConnectionHelpCard situation={id} copy={copyFor(id)} onAction={onAction} {...props} />);
  return onAction;
};

describe("ConnectionHelpCard", () => {
  it("shows the title, the lead and the steps as a numbered list in copy order", () => {
    const copy = copyFor("c64-not-answering");
    renderCard("c64-not-answering");

    expect(screen.getByRole("heading", { name: copy.title })).toBeInTheDocument();
    expect(screen.getByText(copy.lead)).toBeInTheDocument();
    const list = screen.getByRole("list");
    expect(list.tagName).toBe("OL");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(copy.steps.length);
    expect(items.map((item) => item.textContent)).toEqual(copy.steps.map((step) => step.replaceAll("**", "")));
    items.forEach((_, index) => {
      expect(screen.getByTestId(`connection-help-step-${index + 1}`)).toBe(items[index]);
    });
  });

  it("renders the notes under the steps", () => {
    const copy = copyFor("c64-not-answering");
    renderCard("c64-not-answering");
    copy.notes.forEach((note) => expect(screen.getByText(note)).toBeInTheDocument());
  });

  it("renders **Yes** in the save step as strong text and no literal asterisks", () => {
    renderCard("c64-forgot-settings");

    const strong = screen.getByText("Yes", { selector: "strong" });
    expect(strong).toBeInTheDocument();
    expect(strong.closest("li")?.textContent).toContain('choose Yes when asked "Save changes to Flash?"');
    expect(screen.getByTestId("connection-help-card").textContent).not.toContain("**");
  });

  it("shows progress and prevents submitting the repair twice", () => {
    const onAction = renderCard("finish-setup", { repairing: true, waiting: "Turning on access…" });

    expect(screen.getByRole("status")).toHaveTextContent("Turning on access…");
    const primary = screen.getByTestId("connection-help-primary");
    expect(primary).toBeDisabled();
    fireEvent.click(primary);
    expect(onAction).not.toHaveBeenCalled();
  });

  it("calls onAction with the primary and the secondary action ids", () => {
    const onAction = renderCard("c64-not-answering");

    fireEvent.click(screen.getByTestId("connection-help-primary"));
    fireEvent.click(screen.getByTestId("connection-help-secondary"));

    expect(onAction).toHaveBeenNthCalledWith(1, "retry");
    expect(onAction).toHaveBeenNthCalledWith(2, "enter-address");
    expect(screen.getByTestId("connection-help-primary")).toHaveTextContent("Try again");
    expect(screen.getByTestId("connection-help-secondary")).toHaveTextContent("Enter address");
  });

  it("leaves the secondary button out when the copy has none", () => {
    renderCard("password-needed");

    expect(screen.getByTestId("connection-help-primary")).toHaveTextContent("Enter password");
    expect(screen.queryByTestId("connection-help-secondary")).toBeNull();
  });

  it("renders no step list for a situation without steps", () => {
    renderCard("password-needed");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("renders nothing for all-good unless asked to show it", () => {
    const { container } = render(
      <ConnectionHelpCard situation="all-good" copy={copyFor("all-good")} onAction={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the healthy state without buttons when asked to", () => {
    renderCard("all-good", { showAllGood: true });

    expect(screen.getByRole("heading", { name: "Everything is working" })).toBeInTheDocument();
    expect(screen.queryByTestId("connection-help-primary")).toBeNull();
  });

  it("prefixes every test id so two cards on one page stay unique", () => {
    renderCard("c64-not-answering", { testIdPrefix: "home", waiting: SETUP_WATCH_WAITING });

    expect(screen.getByTestId("home-connection-help-card")).toBeInTheDocument();
    expect(screen.getByTestId("home-connection-help-primary")).toBeInTheDocument();
    expect(screen.getByTestId("home-connection-help-secondary")).toBeInTheDocument();
    expect(screen.getByTestId("home-connection-help-step-1")).toBeInTheDocument();
    expect(screen.getByTestId("home-connection-help-waiting")).toHaveTextContent(SETUP_WATCH_WAITING);
    expect(screen.queryByTestId("connection-help-card")).toBeNull();
  });

  it("omits the title when the host surface shows it", () => {
    renderCard("c64-not-answering", { showTitle: false });
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("gives every action button the 44 px minimum target", () => {
    renderCard("c64-not-answering");
    expect(screen.getByTestId("connection-help-primary").className).toContain("min-h-11");
    expect(screen.getByTestId("connection-help-secondary").className).toContain("min-h-11");
  });
});
