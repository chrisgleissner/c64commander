/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { addLog } from "@/lib/logging";

export type WelcomeAddressFormProps = {
  label: string;
  connectLabel: string;
  invalidMessage: string;
  initialValue: string;
  onConnect: (input: string) => void;
  onClose: () => void;
};

/** The inline field for a C64 that has another name or address; it stays on the step it was opened from. */
export function WelcomeAddressForm({
  label,
  connectLabel,
  invalidMessage,
  initialValue,
  onConnect,
  onClose,
}: WelcomeAddressFormProps) {
  const [value, setValue] = useState(initialValue);
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus({ preventScroll: false }), []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      onConnect(value);
      setInvalid(false);
    } catch (error) {
      addLog("warn", "Welcome could not use the typed C64 address", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
      setInvalid(true);
    }
  };

  return (
    <form
      className="space-y-2 rounded-lg border border-border bg-card p-3"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      data-testid="welcome-address-form"
    >
      <Label htmlFor="welcome-address-input" className="text-sm">
        {label}
      </Label>
      <Input
        id="welcome-address-input"
        ref={inputRef}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setInvalid(false);
        }}
        className="min-h-11"
        data-t9-mode="hostname"
        data-testid="welcome-address-input"
      />
      {invalid ? (
        <p role="alert" className="text-sm text-destructive" data-testid="welcome-address-error">
          {invalidMessage}
        </p>
      ) : null}
      <Button type="submit" className="min-h-11 w-full" data-guided-type="button" data-testid="welcome-address-connect">
        {connectLabel}
      </Button>
    </form>
  );
}
