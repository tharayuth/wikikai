import fs from "node:fs";
import { createRequire } from "node:module";

/**
 * The icons a project can carry: the Lucide set, drawn in the same strokes as the
 * portal's own icons and in the text colour, so they follow the theme.
 *
 * Only a name is ever stored or accepted. The drawing always comes from the package,
 * so nothing a user or an agent sends is put into a page as markup.
 */

export interface ProjectIcon {
  name: string;
  /** What goes inside an `<svg viewBox="0 0 24 24">`. */
  svg: string;
}

interface IconFile {
  icons: Record<string, { body: string; hidden?: boolean }>;
  aliases?: Record<string, { parent: string }>;
}

interface IconSet {
  bodies: Map<string, string>;
  /** Earlier names Lucide has since replaced. */
  aliases: Map<string, string>;
  /** Names to offer, leaving out icons Lucide has withdrawn. */
  offered: string[];
}

const SUGGESTIONS = 8;

/** What the picker opens on, before anything is typed: subjects projects tend to have. */
const STARTERS = [
  "folder", "book-open", "file-text", "notebook-pen", "library", "graduation-cap", "school", "flask-conical",
  "server", "database", "cloud", "network", "hard-drive", "cpu", "terminal", "code",
  "globe", "smartphone", "monitor", "bot", "brain", "sparkles", "rocket", "wrench",
  "shopping-cart", "store", "credit-card", "banknote", "receipt", "chart-line", "chart-pie", "calculator",
  "building-2", "factory", "warehouse", "truck", "car", "plane", "map", "house",
  "users", "user-round", "handshake", "briefcase", "calendar", "message-circle", "mail", "megaphone",
  "heart-pulse", "hospital", "paw-print", "leaf", "utensils", "music", "camera", "palette",
  "shield", "lock", "lightbulb", "star",
] as const;

let loaded: IconSet | null = null;

function iconSet(): IconSet {
  if (loaded) return loaded;
  const file = createRequire(import.meta.url).resolve("@iconify-json/lucide/icons.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as IconFile;
  const entries = Object.entries(data.icons);
  loaded = {
    bodies: new Map(entries.map(([name, icon]) => [name, icon.body])),
    aliases: new Map(Object.entries(data.aliases ?? {}).map(([name, alias]) => [name, alias.parent])),
    offered: entries.filter(([, icon]) => !icon.hidden).map(([name]) => name),
  };
  return loaded;
}

/** `CreditCard`, `credit card` and `lucide:credit-card` are all `credit-card`. */
function kebab(raw: string): string {
  return raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/^lucide[:-]/, "");
}

/** The icon with this name, or null when the set has none. */
export function findProjectIcon(raw: string): ProjectIcon | null {
  const { bodies, aliases } = iconSet();
  const name = kebab(raw);
  // Component names run the number into the word: `Building2` is `building-2`.
  for (const candidate of [name, name.replace(/([a-z])(\d)/g, "$1-$2")]) {
    const current = aliases.get(candidate) ?? candidate;
    const svg = bodies.get(current);
    if (svg !== undefined) return { name: current, svg };
  }
  return null;
}

/** How well a name answers one word: the whole name, a word in it, the start of a
 *  word, anywhere in it, or not at all. */
function rank(name: string, word: string): number {
  if (name === word) return 4;
  const parts = name.split("-");
  if (parts.includes(word)) return 3;
  if (parts.some((part) => part.startsWith(word))) return 2;
  return name.includes(word) ? 1 : 0;
}

/** Icons whose name has every word of the query, best match first; a starting choice
 *  when the query is empty. */
export function searchProjectIcons(query: string, limit: number): ProjectIcon[] {
  const { bodies, offered } = iconSet();
  const words = kebab(query).split("-").filter(Boolean);
  if (words.length === 0) {
    return STARTERS.slice(0, limit).flatMap((name) => findProjectIcon(name) ?? []);
  }
  return offered
    .map((name) => {
      const ranks = words.map((word) => rank(name, word));
      return { name, score: ranks.includes(0) ? -1 : ranks.reduce((sum, r) => sum + r, 0) };
    })
    .filter(({ score }) => score >= 0)
    .sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ name }) => ({ name, svg: bodies.get(name) ?? "" }));
}

/** Names close to one that does not exist, matching any of its words. */
function closeNames(raw: string): string[] {
  const words = kebab(raw).split("-").filter((word) => word.length > 1);
  const found = [raw, ...words].flatMap((q) => searchProjectIcons(q, SUGGESTIONS).map((icon) => icon.name));
  return [...new Set(words.length > 0 ? found : [])].slice(0, SUGGESTIONS);
}

export class UnknownProjectIconError extends Error {
  constructor(name: string) {
    const close = closeNames(name);
    super(
      `no Lucide icon named '${name.slice(0, 60)}'. ` +
        (close.length > 0 ? `Close names: ${close.join(", ")}` : "Try a common English noun, e.g. server, book-open, shopping-cart"),
    );
    this.name = "UnknownProjectIconError";
  }
}
