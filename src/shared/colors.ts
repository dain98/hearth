const CLOTH = "#171f42";
/** Smallest OKLab distance at which two threads still read as different people. */
const MIN_DISTANCE = 0.08;

const channels = (hex: string) =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];

function oklab(hex: string) {
  const [r, g, b] = channels(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ] as const;
}

export function colorDistance(a: string, b: string) {
  const [x, y] = [oklab(a), oklab(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

const luminance = (hex: string) => {
  const [r, g, b] = channels(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const tooAlike = (a: string, b: string) => colorDistance(a, b) < MIN_DISTANCE;
/** Whether a thread would be hard to see on the dark cloth. */
export const tooDark = (hex: string) => (luminance(hex) + 0.05) / (luminance(CLOTH) + 0.05) < 3;

/** Every pair here is further apart than MIN_DISTANCE, so one choice never blocks another. */
export const PALETTE: { name: string; hex: string }[] = [
  { name: "Red", hex: "#f3776f" }, { name: "Raspberry", hex: "#e14074" }, { name: "Rust", hex: "#c46b39" },
  { name: "Orange", hex: "#f0954f" }, { name: "Mustard", hex: "#edbd45" }, { name: "Khaki", hex: "#aa9e7b" },
  { name: "Olive", hex: "#968800" }, { name: "Lime", hex: "#7fca23" }, { name: "Sage", hex: "#c2e5a7" },
  { name: "Mint", hex: "#7af87c" }, { name: "Green", hex: "#64c08f" }, { name: "Emerald", hex: "#04a322" },
  { name: "Aqua", hex: "#55f2ed" }, { name: "Sky", hex: "#7dbbf2" }, { name: "Slate", hex: "#688ca0" },
  { name: "Blue", hex: "#457cfd" }, { name: "Violet", hex: "#9c72fe" }, { name: "Lilac", hex: "#b9a3f3" },
  { name: "Lavender", hex: "#f1c5fe" }, { name: "Orchid", hex: "#ed7ef8" }, { name: "Magenta", hex: "#c54ebe" },
  { name: "Pink", hex: "#f19cc3" }, { name: "Mauve", hex: "#b16f8a" }, { name: "Linen", hex: "#eef0f8" },
];
