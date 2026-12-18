/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";
import { welcomeCopy } from "@/lib/welcome/welcomeCopy";

const FORBIDDEN =
  /\b(HTTP|REST|FTP|Telnet|IP|host|socket|timeout|timed out|error|WebView|firmware booting)\b|\b[1-5]\d\d\b/;
const HANDSET = /callback|8020|pixel/i;
const BRITISH =
  /\b(colour|behaviour|organise|recognise|centre|licence|catalogue|grey|whilst|towards|cancelled|travelled)\b/i;

const stringsIn = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value && typeof value === "object"
      ? Object.values(value).flatMap(stringsIn)
      : [];

const textsOf = (variantId: string) => {
  const copy = welcomeCopy(variantId, "App name");
  return [...stringsIn({ ...copy, connected: { ...copy.connected, title: undefined } }), copy.connected.title("Name")];
};

describe.each(["c64commander", "c64u-remote"])("welcome copy in the %s edition", (variantId) => {
  it("uses none of the words a person with a C64 should never have to read", () => {
    for (const text of textsOf(variantId)) expect(text, text).not.toMatch(FORBIDDEN);
  });

  it("names no handset and uses American spelling", () => {
    for (const text of textsOf(variantId)) {
      expect(text, text).not.toMatch(HANDSET);
      expect(text, text).not.toMatch(BRITISH);
    }
  });

  it("writes every button and card title in sentence case", () => {
    const copy = welcomeCopy(variantId, "App name");
    const titles = [
      copy.choose.title,
      copy.choose.c64.title,
      copy.choose.sidPlayer.title,
      copy.choose.demo.title,
      copy.connect.title,
      copy.connect.titleOnUpdate,
      copy.another.title,
      copy.another.searchAgain,
      copy.footer.close,
      copy.footer.done,
      copy.sidPlayer.title,
      copy.demo.title,
      copy.footer.skip,
      copy.footer.back,
      copy.footer.next,
      copy.connect.retry,
      copy.connect.network.cable,
      copy.connect.network.wifi,
      copy.connect.network.unsure,
    ];
    for (const title of titles) {
      const words = title.split(" ").slice(1);
      const capitalised = words.filter(
        (word) => /^[A-Z][a-z]/.test(word) && !/^(Wi-Fi|Demo|Mode|SID|Ultimate)/.test(word),
      );
      expect(capitalised, title).toEqual([]);
    }
  });
});

describe("welcome copy per edition", () => {
  it("names the device the way each edition does", () => {
    expect(welcomeCopy("c64u-remote", "x").choose.c64).toEqual({
      title: "Connect a C64",
      line: "C64 Ultimate",
    });
    expect(welcomeCopy("c64commander", "x").choose.c64).toEqual({
      title: "Connect a C64",
      line: "C64 Ultimate, Ultimate 64 or Ultimate-II+",
    });
  });

  it("greets by the app's own name and says phone or phone or tablet as the edition does", () => {
    expect(welcomeCopy("c64u-remote", "C64U Remote").intro.title).toBe("Welcome to C64U Remote");
    expect(welcomeCopy("c64u-remote", "x").choose.sidPlayer.title).toBe("Play C64 music");
    expect(welcomeCopy("c64commander", "x").choose.sidPlayer.line).toBe("On this phone or tablet · no C64 needed");
  });

  it("describes automatic checks and manual retry in plain language", () => {
    const { connect } = welcomeCopy("c64commander", "x");
    expect(connect.watching).toBe("Checking every few seconds. We’ll continue when your C64 answers.");
    expect(connect.checking).toBe("Checking…");
    expect(connect.stillNoAnswer).toBe("Still no answer. Checked just now.");
  });
});
