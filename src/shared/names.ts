/** The first letter of a name, or up to three where others in the house start the same way. */
export function initials(name: string, others: string[]) {
  const start = (text: string, n: number) => [...text].slice(0, n).join("");
  const length = [1, 2, 3].find((n) => !others.some((o) => start(o, n).toLowerCase() === start(name, n).toLowerCase())) ?? 2;
  return start(name, length);
}
