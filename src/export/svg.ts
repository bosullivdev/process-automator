import type { Party, Process, Team } from "../model/types";
import { laneLegendName } from "../graph/lane-blocks";
import type { LayoutResult } from "../graph/layout-types";
import { UNASSIGNED_LANE } from "../graph/layout-types";
import { resolveColour, UNASSIGNED_COLOUR } from "../design/palette";
import { partyInitials } from "../model/party";
import { fontFaceCss, loadAllFonts } from "./fonts";

export interface ExportContext {
  process: Process;
  parties: Party[];
  layout: LayoutResult;
  theme: "light" | "dark";
  /** The live map <svg> element; its content group is cloned. */
  svgEl: SVGSVGElement;
  /** Extra title-block line when one team's variant is shown, e.g. "Team: North (highlighted)". */
  teamLine?: string;
  /** Team registry, for the arrow-colour legend when the process has team-specific parts. */
  teams?: Team[];
}

const PAD = 32;
const TITLE_H = 64;
const LEGEND_ROW = 24;
/** Space between the map and the key, from a section heading to its first row, and between sections. */
const LEGEND_TOP = 20;
const LEGEND_HEAD = 20;
const LEGEND_GAP = 14;

/** Resolve CSS custom properties used in the map into literal values. */
function cssVars(theme: "light" | "dark"): Record<string, string> {
  const probe = document.createElement("div");
  probe.className = theme === "dark" ? "dark" : "";
  probe.style.display = "none";
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const names = [
    "--bg",
    "--surface",
    "--surface-2",
    "--border",
    "--border-strong",
    "--text",
    "--text-muted",
    "--edge",
    "--unassigned",
    "--color-accent",
    "--color-warn",
    "--color-danger",
  ];
  const out: Record<string, string> = {};
  for (const n of names)
    out[n] =
      cs.getPropertyValue(n).trim() || document.documentElement.style.getPropertyValue(n) || "";
  probe.remove();
  // Fallbacks when the probe cannot see :root/.dark values (e.g. tests).
  const defaults: Record<string, string> =
    theme === "dark"
      ? {
          "--bg": "#121214",
          "--surface": "#1c1c1f",
          "--surface-2": "#232327",
          "--border": "#2e2e33",
          "--border-strong": "#3f3f46",
          "--text": "#f4f4f5",
          "--text-muted": "#a1a1aa",
          "--edge": "#71717a",
          "--unassigned": "#71717a",
        }
      : {
          "--bg": "#fafafa",
          "--surface": "#ffffff",
          "--surface-2": "#f4f4f5",
          "--border": "#e4e4e7",
          "--border-strong": "#d4d4d8",
          "--text": "#18181b",
          "--text-muted": "#71717a",
          "--edge": "#9ca3af",
          "--unassigned": "#9ca3af",
        };
  const accent: Record<string, string> = {
    "--color-accent": "#5b5fc7",
    "--color-warn": "#d97706",
    "--color-danger": "#dc2626",
  };
  for (const [k, v] of Object.entries({ ...defaults, ...accent })) if (!out[k]) out[k] = v;
  return out;
}

function replaceVars(s: string, vars: Record<string, string>): string {
  return s.replace(/var\((--[\w-]+)\)/g, (_, name: string) => vars[name] ?? "#000");
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Build a standalone SVG document string for the active process map. */
export async function buildExportSvg(ctx: ExportContext): Promise<string> {
  const { process, parties, layout, theme, svgEl, teamLine, teams = [] } = ctx;
  const vars = cssVars(theme);
  const fonts = await loadAllFonts();

  // Clone content: defs + the transformed group, with the transform reset.
  const defs = svgEl.querySelector("defs")?.outerHTML ?? "";
  const group = svgEl.querySelector(":scope > g");
  const clone = group?.cloneNode(true) as SVGGElement | null;
  if (clone) {
    clone.removeAttribute("transform");
    // Controls that only appear on hover have no place in a file.
    clone.querySelectorAll("[data-screen-only]").forEach((el) => el.remove());
    clone.querySelectorAll("[tabindex]").forEach((el) => el.removeAttribute("tabindex"));
    clone.querySelectorAll("[class]").forEach((el) => el.removeAttribute("class"));
    clone.querySelectorAll("[style]").forEach((el) => el.removeAttribute("style"));
  }
  const content = clone?.outerHTML ?? "";

  // Legend: every party referenced by the process as an owner or contributor,
  // in lane order first, then contributors-only parties, then Unassigned.
  const referenced: string[] = [];
  for (const l of layout.lanes) if (l.id !== UNASSIGNED_LANE) referenced.push(l.id);
  for (const st of process.steps) {
    for (const c of st.contributorIds) {
      if (!referenced.includes(c) && parties.some((p) => p.id === c)) referenced.push(c);
    }
  }
  const lanes = referenced.map((id) => {
    const p = parties.find((x) => x.id === id);
    const c = p ? resolveColour(p.colourIndex, theme, p.colourOverride) : UNASSIGNED_COLOUR[theme];
    const name = p?.name ?? "Unknown";
    return {
      name: laneLegendName(name, id, layout.groups),
      colour: c.fill,
      text: c.text,
      initials: partyInitials(name),
    };
  });
  if (layout.lanes.some((l) => l.id === UNASSIGNED_LANE)) {
    const c = UNASSIGNED_COLOUR[theme];
    lanes.push({ name: "Unassigned", colour: c.fill, text: c.text, initials: "" });
  }

  // Teams get a legend only when something in the process is team-specific.
  const scoped = process.steps.some(
    (s) => s.teamIds.length > 0 || s.next.some((l) => l.teamIds && l.teamIds.length > 0),
  );
  const teamRows = scoped
    ? teams.map((t) => ({ name: t.name, colour: resolveColour(t.colourIndex, theme).fill }))
    : [];

  // The key under the map: one section per kind of thing, stacked, each placed
  // by a running offset so a section can never land on the one above it. Text
  // sits on explicit baselines because PDF output ignores dominant-baseline.
  const textAttrs = `font-size="12" fill="${vars["--text"]}"`;
  const sections: Array<{ heading: string; rows: string[] }> = [];
  if (lanes.length)
    sections.push({
      heading: "PARTIES",
      rows: lanes.map(
        (l) =>
          `<circle cx="9" cy="9" r="9" fill="${l.colour}"/>` +
          (l.initials
            ? `<text x="9" y="12" text-anchor="middle" font-size="8" font-weight="700" fill="${l.text}">${esc(l.initials)}</text>`
            : "") +
          `<text x="26" y="13.5" ${textAttrs}>${esc(l.name)}</text>`,
      ),
    });
  if (teamRows.length)
    sections.push({
      heading: "TEAMS (arrow colours)",
      rows: teamRows.map(
        (t) =>
          `<line x1="0" y1="9" x2="18" y2="9" stroke="${t.colour}" stroke-width="2.5"/>` +
          `<text x="26" y="13.5" ${textAttrs}>${esc(t.name)}</text>`,
      ),
    });
  // Explain the red outline only when the map has one.
  if (process.steps.some((s) => s.missingInfo))
    sections.push({
      heading: "KEY",
      rows: [
        `<rect x="0" y="2" width="18" height="14" rx="3" fill="${vars["--surface"]}" stroke="${vars["--color-danger"]}" stroke-width="2.5"/>` +
          `<text x="26" y="13.5" ${textAttrs}>Red outline: missing information</text>`,
      ],
    });

  const mapBottom = PAD + TITLE_H + layout.height;
  let legend = "";
  let legendH = 0;
  for (const sec of sections) {
    const top = mapBottom + LEGEND_TOP + legendH;
    legend += `<text x="${PAD}" y="${top + 10}" font-size="11" font-weight="600" fill="${vars["--text-muted"]}">${esc(sec.heading)}</text>`;
    sec.rows.forEach((row, i) => {
      legend += `<g transform="translate(${PAD}, ${top + LEGEND_HEAD + i * LEGEND_ROW})">${row}</g>`;
    });
    legendH += LEGEND_HEAD + sec.rows.length * LEGEND_ROW + LEGEND_GAP;
  }
  if (sections.length) legendH += LEGEND_TOP - LEGEND_GAP;

  const width = Math.max(layout.width, 420) + PAD * 2;
  const height = mapBottom + legendH + PAD;
  const meta = [
    process.owner && `Owner: ${process.owner}`,
    process.version && `Version: ${process.version}`,
    process.date && `Date: ${process.date}`,
    teamLine,
  ]
    .filter(Boolean)
    .join("   ·   ");

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter, system-ui, sans-serif">` +
    `<style>${fontFaceCss(fonts)}\ntext{font-family:Inter,system-ui,sans-serif}\ntext[data-font="mono"]{font-family:"JetBrains Mono",ui-monospace,monospace}</style>` +
    `<rect width="100%" height="100%" fill="${vars["--bg"]}"/>` +
    `<g transform="translate(${PAD}, ${PAD})">` +
    `<text x="0" y="14" font-size="20" font-weight="600" fill="${vars["--text"]}">${esc(process.name)}</text>` +
    (meta
      ? `<text x="0" y="40" font-size="12" fill="${vars["--text-muted"]}">${esc(meta)}</text>`
      : "") +
    `</g>` +
    `<g transform="translate(${PAD}, ${PAD + TITLE_H})">${defs}${content}</g>` +
    legend +
    `</svg>`;
  return replaceVars(svg, vars);
}

export function svgToBlob(svg: string): Blob {
  return new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
}
