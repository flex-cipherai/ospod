/**
 * Reads CSV exports from Apple Podcasts Connect and Spotify for Creators. Neither has a public API,
 * and their column names change now and then, so columns are recognised by what they contain
 * rather than by exact name. Runs in the browser: only the numbers are sent to Ospod.
 */

export type PlatformRow = { title: string | null; day: string | null; metrics: Record<string, number> };
export type ParsedFile = { rows: PlatformRow[]; columns: { header: string; key: string }[]; titleColumn: string | null; dateColumn: string | null };

/** Splits CSV text into rows of cells. Handles quotes, commas and line breaks inside quotes, and tab-separated files. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^﻿/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? "\t" : (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** "1,234" → 1234, "12.5%" → 12.5, "1:02:03" → hours (1.03…). null if it isn't a number. */
export function toNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s || s === "-" || s === "—") return null;
  const time = s.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (time) {
    const [h, m, sec] = time[3] !== undefined ? [Number(time[1]), Number(time[2]), Number(time[3])] : [0, Number(time[1]), Number(time[2])];
    return Math.round((h + m / 60 + sec / 3600) * 100) / 100;
  }
  const n = Number(s.replace(/[,\s%]/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** ISO date from "2026-11-03", "11/03/2026", "3 Nov 2026"… or null. */
export function toDay(raw: string): string | null {
  const s = raw.trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  const t = Date.parse(s);
  if (!Number.isNaN(t) && /[a-z]/i.test(s) && /\d{4}/.test(s)) return new Date(t + 12 * 3_600_000).toISOString().slice(0, 10);
  return null;
}

/** Ospod's name for a numeric column, or a tidy version of its own name. */
export function metricKey(header: string): string {
  const h = header.toLowerCase();
  if (/average|avg|median|rate|%|percent|completion|consumption/.test(h) && !/time listened/.test(h)) return `avg_${slug(h)}`;
  if (/engaged/.test(h)) return "engaged";
  if (/follower|subscriber/.test(h)) return "followers";
  if (/listener|audience/.test(h)) return "listeners";
  if (/hour|time listened|listening time/.test(h)) return "hours";
  if (/start/.test(h)) return "starts";
  if (/stream|play|download/.test(h)) return "plays";
  return slug(h);
}

const slug = (s: string) => s.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "value";

export function readPlatformFile(text: string): ParsedFile {
  const table = parseCsv(text);
  if (table.length < 2) throw new Error("That file doesn't have any rows.");
  // Some exports put a title line or two above the real header: use the first row with 2+ filled cells.
  const headerIndex = table.findIndex((r) => r.filter((c) => c.trim()).length >= 2);
  const header = table[headerIndex].map((h) => h.trim());
  const body = table.slice(headerIndex + 1);

  const isNumericColumn = (i: number) => {
    const vals = body.map((r) => r[i] ?? "").filter((v) => v.trim() !== "");
    return vals.length > 0 && vals.filter((v) => toNumber(v) !== null).length / vals.length >= 0.8;
  };
  const isDateColumn = (i: number) => {
    const vals = body.map((r) => r[i] ?? "").filter((v) => v.trim() !== "").slice(0, 50);
    return vals.length > 0 && vals.every((v) => toDay(v) !== null && !/^\d+(\.\d+)?$/.test(v.trim()));
  };

  // A release date describes the episode, not the day the numbers are for.
  const isReleaseDate = (h: string) => /release|publish|upload|created/i.test(h);
  let dateIdx = header.findIndex((h, i) => /date|day|week|month|period/i.test(h) && !isReleaseDate(h) && isDateColumn(i));
  if (dateIdx < 0) dateIdx = header.findIndex((h, i) => !isReleaseDate(h) && isDateColumn(i));
  const titleIdx = header.findIndex(
    (h, i) => i !== dateIdx && /episode|title|name/i.test(h) && !/\bid\b|url|guid|link|date|number|#/i.test(h) && !isNumericColumn(i),
  );

  const columns: { header: string; key: string; index: number }[] = [];
  const used = new Set<string>();
  header.forEach((h, i) => {
    if (i === dateIdx || i === titleIdx || !h || isReleaseDate(h) || !isNumericColumn(i)) return;
    if (/\bid\b|number|season|#|year/i.test(h)) return;
    let key = metricKey(h);
    while (used.has(key)) key = `${key}_2`;
    used.add(key);
    columns.push({ header: h, key, index: i });
  });
  if (columns.length === 0) throw new Error("We couldn't find any numbers in that file. Check it's the CSV export from Apple Podcasts Connect or Spotify for Creators.");

  let rows: PlatformRow[] = body.map((r) => ({
    title: titleIdx >= 0 ? (r[titleIdx] ?? "").trim() || null : null,
    day: dateIdx >= 0 ? toDay(r[dateIdx] ?? "") : null,
    metrics: Object.fromEntries(columns.flatMap((c) => {
      const n = toNumber(r[c.index] ?? "");
      return n === null ? [] : [[c.key, n]];
    })),
  }));
  rows = rows.filter((r) => Object.keys(r.metrics).length > 0 && !/^total/i.test(r.title ?? ""));

  // Very long daily-per-episode files: keep one total per episode so the upload stays small.
  if (rows.length > 3000 && titleIdx >= 0) {
    const byTitle = new Map<string, PlatformRow>();
    for (const r of rows) {
      const key = r.title ?? "";
      const acc = byTitle.get(key) ?? { title: r.title, day: null, metrics: {} };
      for (const [k, v] of Object.entries(r.metrics)) if (!k.startsWith("avg_")) acc.metrics[k] = (acc.metrics[k] ?? 0) + v;
      byTitle.set(key, acc);
    }
    rows = [...byTitle.values()];
  }
  // Keeps the upload under the website's 1 MB limit for a single request.
  if (rows.length > 8000) rows = rows.slice(-8000);

  return {
    rows,
    columns: columns.map(({ header: h, key }) => ({ header: h, key })),
    titleColumn: titleIdx >= 0 ? header[titleIdx] : null,
    dateColumn: dateIdx >= 0 ? header[dateIdx] : null,
  };
}
