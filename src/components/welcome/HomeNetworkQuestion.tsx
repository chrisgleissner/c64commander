/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { READING_STOP_ATTR } from "@/lib/input/discovery";
import { homeNetworkHelp, type HomeNetworkAnswer } from "@/lib/welcome/homeNetworkHelp";
import type { WelcomeCopy } from "@/lib/welcome/welcomeCopy";
import { cn } from "@/lib/utils";

const ANSWERS: HomeNetworkAnswer[] = ["cable", "wifi", "unsure"];

export type HomeNetworkQuestionProps = {
  copy: WelcomeCopy["connect"]["network"];
  variantId: string;
  answer: HomeNetworkAnswer | null;
  onAnswer: (answer: HomeNetworkAnswer) => void;
};

const readingStop = { tabIndex: 0, [READING_STOP_ATTR]: "true" } as const;

/** Whether the C64 is on the home network at all, which no later step can fix, and the steps for each answer. */
export function HomeNetworkQuestion({ copy, variantId, answer, onAnswer }: HomeNetworkQuestionProps) {
  const help = answer ? homeNetworkHelp(answer, variantId) : null;
  return (
    <section className="space-y-1" data-testid="welcome-network-question">
      <p className="text-base font-semibold" data-guided-type="body" id="welcome-network-question-text">
        {copy.question}
      </p>
      <div role="group" aria-labelledby="welcome-network-question-text" className="grid grid-cols-1 gap-1">
        {ANSWERS.map((choice) => (
          <button
            key={choice}
            type="button"
            aria-pressed={answer === choice}
            onClick={() => onAnswer(choice)}
            data-testid={`welcome-network-${choice}`}
            className={cn(
              "flex min-h-11 w-full items-center rounded-lg border bg-card px-2 py-0.5 text-left text-base",
              answer === choice ? "border-primary font-semibold" : "border-border",
            )}
            data-guided-type="body"
          >
            {copy[choice]}
          </button>
        ))}
      </div>
      {help ? (
        <div className="space-y-1 rounded-lg border border-border p-2" data-testid="welcome-network-steps">
          {help.heading ? (
            <p className="text-base font-semibold" data-guided-type="body">
              {help.heading}
            </p>
          ) : null}
          {help.lead ? (
            <p className="text-base" data-guided-type="body" {...readingStop}>
              {help.lead}
            </p>
          ) : null}
          <ol className="list-decimal space-y-1 pl-6">
            {help.steps.map((step) => (
              <li
                key={step}
                className="min-h-11 whitespace-pre-line text-base"
                data-guided-type="body"
                data-testid="welcome-network-step"
                {...readingStop}
              >
                {step}
              </li>
            ))}
          </ol>
          {help.otherModels ? (
            <p
              className="text-base"
              data-guided-type="body"
              data-testid="welcome-network-other-models"
              {...readingStop}
            >
              {help.otherModels}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
