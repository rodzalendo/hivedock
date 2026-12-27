import { expect, it } from "vitest";
import { dicts } from "./i18n";

const sources = import.meta.glob(["./**/*.tsx", "./**/*.ts", "!./**/*.test.*", "!./demo.ts"], {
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

it("names every action the server writes to the activity log", () => {
  const go = Object.values(
    import.meta.glob("../../internal/server/*.go", { query: "?raw", import: "default", eager: true }),
  ).join("\n") as string;
  const actions = [
    ...[...go.matchAll(/^\t"(?:POST|PUT|DELETE) [^"]+":\s*"([^"]+)"/gm)].map((m) => m[1]),
    ...[...go.matchAll(/Action: "([a-z0-9.]+\.[a-z0-9.]+|login|logout)"/g)].map((m) => m[1]),
  ];
  expect(actions.length).toBeGreaterThan(20);
  expect(actions.filter((a) => !(`activity.${a}` in dicts.en))).toEqual([]);
});

it("defines every key the code asks for", () => {
  const missing = new Set<string>();
  for (const [file, text] of Object.entries(sources)) {
    if (file.endsWith("i18n.tsx")) continue;
    for (const m of text.matchAll(/["']((?:common|updates|stacks|op|toast|logs|auth|drift|nav|time|settings|dashboard|sidebar|account|shell|activity)\.[\w.]+)["']/g)) {
      if (!(m[1] in dicts.en)) missing.add(m[1]);
    }
  }
  expect([...missing]).toEqual([]);
});
