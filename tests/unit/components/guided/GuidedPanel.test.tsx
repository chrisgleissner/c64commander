/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GuidedPanelFooter } from "@/components/guided/GuidedPanelFooter";
import { GuidedPanelHeader } from "@/components/guided/GuidedPanelHeader";

const footer = (props: Partial<Parameters<typeof GuidedPanelFooter>[0]> = {}) =>
  render(
    <GuidedPanelFooter
      testIdPrefix="welcome"
      onSkip={vi.fn()}
      onBack={vi.fn()}
      backDisabled={false}
      primaryLabel="Next"
      onPrimary={vi.fn()}
      {...props}
    />,
  );

describe("GuidedPanelFooter", () => {
  it("labels the leaving button Skip unless told otherwise", () => {
    footer();
    expect(screen.getByTestId("welcome-skip")).toHaveTextContent("Skip");
  });

  it("labels the leaving button as asked and keeps it a button that calls onSkip", () => {
    const onSkip = vi.fn();
    footer({ skipLabel: "Close", onSkip });
    fireEvent.click(screen.getByTestId("welcome-skip"));
    expect(screen.getByTestId("welcome-skip")).toHaveTextContent("Close");
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("drops the Back button when it is hidden", () => {
    footer({ backHidden: true });
    expect(screen.queryByTestId("welcome-back")).toBeNull();
    expect(screen.getByTestId("welcome-next")).toBeInTheDocument();
  });
});

describe("GuidedPanelHeader", () => {
  it("shows the step counter when there is more than one step", () => {
    render(<GuidedPanelHeader titleId="t" title="Title" stepNumber={1} stepCount={2} testIdPrefix="welcome" />);
    expect(screen.getByTestId("welcome-progress")).toHaveAttribute("data-step-count", "2");
  });

  it("shows no counter for a single step", () => {
    render(<GuidedPanelHeader titleId="t" title="Title" stepNumber={1} stepCount={1} testIdPrefix="welcome" />);
    expect(screen.queryByTestId("welcome-progress")).toBeNull();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Title");
  });
});
