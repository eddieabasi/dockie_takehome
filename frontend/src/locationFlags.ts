/** Best-effort ISO 3166-1 alpha-2 from UI labels like "Houston, TX, USA" or "Lagos, NG". */
export function iso2FromLocationLabel(label: string): string | undefined {
  const seg = label
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const last = seg[seg.length - 1]?.toUpperCase();
  if (!last) return undefined;

  const aliases: Record<string, string> = {
    USA: "us",
    US: "us",
    "UNITED STATES": "us",
    "UNITED STATES OF AMERICA": "us",
    NG: "ng",
    NIGERIA: "ng",
  };
  if (aliases[last]) return aliases[last];
  if (/^[A-Z]{2}$/.test(last)) return last.toLowerCase();
  return undefined;
}
