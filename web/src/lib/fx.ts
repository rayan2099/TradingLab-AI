export type Rate = { base: string; quote: string; rate: number; as_of: string };
/** Adds amounts in different currencies only when a stored rate exists. Anything without one is named, not guessed. */
export function totalIn(target: string, items: { amount: number; currency: string; label: string }[], rates: Rate[]) {
  const sorted = [...rates].sort((a, b) => +new Date(b.as_of) - +new Date(a.as_of));
  let total = 0;
  const excluded: string[] = [];
  const used: Rate[] = [];
  for (const i of items) {
    if (i.currency === target) {
      total += i.amount;
      continue;
    }
    const r = sorted.find((x) => (x.base === i.currency && x.quote === target) || (x.base === target && x.quote === i.currency));
    if (!r) {
      excluded.push(i.label);
      continue;
    }
    total += r.base === target ? i.amount / r.rate : i.amount * r.rate;
    if (!used.includes(r)) used.push(r);
  }
  return { total, excluded, used };
}
