import { expect, it } from "vitest";
import { dicts } from "./i18n";

const sources = import.meta.glob(["./**/*.tsx", "./**/*.ts", "!./**/*.test.*"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

it("has every string, with the same placeholders, in every language", () => {
  const vars = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join();
  for (const [lang, dict] of Object.entries(dicts)) {
    expect(Object.keys(dict).sort(), lang).toEqual(Object.keys(dicts.en).sort());
    for (const key of Object.keys(dict)) {
      expect(vars(dict[key]), `${lang} ${key}`).toBe(vars(dicts.en[key]));
    }
  }
});

it("defines every key the code asks for", () => {
  const missing = new Set<string>();
  for (const [file, text] of Object.entries(sources)) {
    if (file.endsWith("i18n.tsx")) continue;
    for (const m of text.matchAll(/["']((?:common|updates|stacks|op|toast|logs|auth|drift|nav|time|settings|dashboard|sidebar)\.[\w.]+)["']/g)) {
      if (!(m[1] in dicts.en)) missing.add(m[1]);
    }
  }
  expect([...missing]).toEqual([]);
});
