import type { Hitokoto } from "../lib/hitokoto";
import quotes from "./data/hitokoto/quotes.json";

function randomIndex(max: number) {
  if (max <= 0) return 0;
  const bytes = new Uint32Array(1);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return bytes[0] % max;
  }
  return Math.floor(Math.random() * max);
}

export function getRandomHitokoto(previous?: string): Hitokoto {
  const previousIndex = previous !== undefined && /^\d{1,6}$/.test(previous) ? Number(previous) : -1;
  const excludePrevious = previousIndex >= 0 && previousIndex < quotes.length;
  let index = randomIndex(quotes.length - (excludePrevious ? 1 : 0));
  if (excludePrevious && index >= previousIndex) index++;
  return { index, ...quotes[index] };
}
