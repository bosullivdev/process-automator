import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Party, Process, Team } from "../../model/types";
import type { Flag } from "../../model/validate";
import { linkTeams, stepInTeam, teamNames as namesOf, type TeamFocus } from "../../model/team";
import type { LayoutGraph, LayoutResult } from "../../graph/layout-types";
import { UNASSIGNED_LANE } from "../../graph/layout-types";
import { moveSpan, siblingIndex, siblingSpans, type Span } from "../../graph/lane-blocks";
import {
  resolveColour,
  UNASSIGNED_COLOUR,
  withAlpha,
  type ResolvedColour,
} from "../../design/palette";
import { useResolvedTheme } from "../../hooks/useTheme";
import { usePanZoom } from "../../hooks/usePanZoom";
import { MapNode, type NodeColours } from "./MapNode";
import { MapEdge, type EdgeLine } from "./MapEdge";

interface Props {
  process: Process;
  parties: Party[];
  teams: Team[];
  /** Fades everything outside the team in "highlight" mode; "isolate" is applied upstream. */
  focus: TeamFocus | null;
  graph: LayoutGraph;
  layout: LayoutResult | null;
  updating: boolean;
  mode: "simple" | "bpmn";
  annotations: "full" | "minimal";
  /** Keep each lane's title band at the leading edge of the view while the map is panned. */
  pinLanes?: boolean;
  selectedStepId: string | null;
  flags: Map<string, Flag[]>;
  onSelect: (stepId: string | null) => void;
  onReorderLanes: (laneOrder: string[]) => void;
}

export function MapView({
  process,
  parties,
  teams,
  focus,
  graph,
  layout,
  updating,
  mode,
  annotations,
  pinLanes = false,
  selectedStepId,
  flags,
  onSelect,
  onReorderLanes,
}: Props) {
  const theme = useResolvedTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const pz = usePanZoom(containerRef);
  const { t, fit, reveal, onWheel } = pz;
  const fittedFor = useRef<string | null>(null);
  const selectionFromMap = useRef(false);

  const partyById = useMemo(() => new Map(parties.map((p) => [p.id, p])), [parties]);
  const stepById = useMemo(() => new Map(process.steps.map((s) => [s.id, s])), [process.steps]);
  const nodeKind = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const edgeById = useMemo(() => new Map(graph.edges.map((e) => [e.id, e])), [graph.edges]);

  const laneColour = (laneId: string): ResolvedColour => {
    if (laneId === UNASSIGNED_LANE) return UNASSIGNED_COLOUR[theme];
    const p = partyById.get(laneId);
    return p ? resolveColour(p.colourIndex, theme, p.colourOverride) : UNASSIGNED_COLOUR[theme];
  };
  const laneName = (laneId: string) =>
    laneId === UNASSIGNED_LANE ? "Unassigned" : (partyById.get(laneId)?.name ?? "Unknown");

  // Keep the whole map in view after each layout until the user pans or zooms;
  // switching process or orientation starts afresh. Fitting happens before
  // paint so a new layout is never shown, even for a frame, at the old position.
  const userAdjusted = useRef(false);
  // Wheel over the map pans it and Ctrl/Cmd+wheel zooms it, never the page.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handle = (e: WheelEvent) => {
      userAdjusted.current = true;
      onWheel(e);
    };
    el.addEventListener("wheel", handle, { passive: false });
    return () => el.removeEventListener("wheel", handle);
  }, [onWheel]);
  useLayoutEffect(() => {
    if (!layout || layout.width === 0) return;
    const key = `${process.id}:${layout.orientation}`;
    if (fittedFor.current !== key) {
      fittedFor.current = key;
      userAdjusted.current = false;
    }
    if (!userAdjusted.current) fit(layout.width, layout.height);
  }, [layout, process.id, fit]);

  // When the selection changes from outside the map, pan to the node.
  useEffect(() => {
    if (!selectedStepId || !layout) return;
    if (selectionFromMap.current) {
      selectionFromMap.current = false;
      return;
    }
    const n = layout.nodes.find((x) => x.id === selectedStepId);
    if (n) reveal(n.x, n.y, n.width, n.height);
  }, [selectedStepId, layout, reveal]);

  // ---- reordering lanes and the organisation boxes that group them
  const horizontal = layout?.orientation === "horizontal";
  const laneIndex = useMemo(
    () => new Map((layout?.lanes ?? []).map((l, i) => [l.id, i])),
    [layout],
  );
  /** Lanes that can be reordered: every lane but Unassigned, which stays last. */
  const partyLaneCount = (layout?.lanes ?? []).filter((l) => l.id !== UNASSIGNED_LANE).length;
  const spanOfLanes = (laneIds: string[]): Span => ({
    start: laneIndex.get(laneIds[0]) ?? 0,
    end: laneIndex.get(laneIds[laneIds.length - 1]) ?? 0,
  });
  const groupSpans = (layout?.groups ?? []).map((g) => spanOfLanes(g.laneIds));
  /** The blocks a block can be reordered among: its neighbours inside the same organisation box. */
  const siblingsOf = (span: Span) => siblingSpans(span, groupSpans, partyLaneCount);
  /** Where a block starts and ends across the lanes. */
  const extentOf = (span: Span): [number, number] => {
    const a = layout!.lanes[span.start];
    const b = layout!.lanes[span.end];
    return horizontal ? [a.y, b.y + b.height] : [a.x, b.x + b.width];
  };

  const [drag, setDrag] = useState<{ span: Span; pos: number } | null>(null);
  const inDrag = (span: Span) =>
    !!drag && span.start >= drag.span.start && span.end <= drag.span.end;
  let drop: { siblings: Span[]; from: number; to: number } | null = null;
  if (drag && layout) {
    const siblings = siblingsOf(drag.span);
    let to = siblings.length - 1;
    for (let i = 0; i < siblings.length; i++) {
      const [start, end] = extentOf(siblings[i]);
      if (drag.pos < (start + end) / 2) {
        to = i;
        break;
      }
    }
    drop = { siblings, from: siblingIndex(siblings, drag.span), to };
  }

  const toContent = (clientX: number, clientY: number) => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { x: (clientX - rect.left - t.x) / t.k, y: (clientY - rect.top - t.y) / t.k };
  };
  const dragPos = (e: React.PointerEvent) => {
    const p = toContent(e.clientX, e.clientY);
    return horizontal ? p.y : p.x;
  };

  /** Move one block to another place among its siblings, keeping lanes with no steps after the drawn ones. */
  const reorder = (siblings: Span[], from: number, to: number) => {
    if (!layout || from < 0 || to < 0 || to >= siblings.length || from === to) return;
    const visible = layout.lanes.map((l) => l.id).filter((id) => id !== UNASSIGNED_LANE);
    const hidden = process.laneOrder.filter((id) => !visible.includes(id));
    onReorderLanes([...moveSpan(visible, siblings, from, to), ...hidden]);
  };
  const onHandlePointerDown = (e: React.PointerEvent, span: Span) => {
    if (!layout || siblingsOf(span).length < 2) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setDrag({ span, pos: dragPos(e) });
  };
  const onHandlePointerMove = (e: React.PointerEvent) => {
    if (drag) setDrag({ ...drag, pos: dragPos(e) });
  };
  const onHandlePointerUp = () => {
    if (!drag || !drop) return;
    setDrag(null);
    reorder(drop.siblings, drop.from, drop.to);
  };
  const moveBlock = (span: Span, delta: -1 | 1) => {
    const siblings = siblingsOf(span);
    const i = siblingIndex(siblings, span);
    reorder(siblings, i, i + delta);
  };

  /**
   * The handle of a block, a lane title or an organisation box: drag it, or
   * use the arrow keys or the buttons that appear on hover, to reorder the
   * block among its neighbours.
   */
  const handle = (o: {
    span: Span;
    /** "Lane Sales" or "Finance": what the block is, for screen readers. */
    label: string;
    /** The same, as it reads after "Move": "lane Sales". */
    moveLabel: string;
    box: { x: number; y: number; width: number; height: number };
    /** Buttons sit inside the box (organisation boxes) or just past its end (lane titles). */
    buttons: "inside" | "outside";
    kind: "lane" | "group";
    movable: boolean;
    children: ReactNode;
  }) => {
    const siblings = o.movable ? siblingsOf(o.span) : [];
    const at = siblingIndex(siblings, o.span);
    const canBack = at > 0;
    const canFwd = at >= 0 && at < siblings.length - 1;
    const endX = o.box.x + o.box.width;
    const endY = o.box.y + o.box.height;
    // Buttons line up along the lane axis at the far end of the box.
    const ax = o.buttons === "inside" ? o.box.x + o.box.width / 2 : endX + 14;
    const ay = o.buttons === "inside" ? o.box.y + o.box.height / 2 : endY + 14;
    const moveButton = (delta: -1 | 1) => {
      const cx = horizontal ? ax : delta < 0 ? endX - 33 : endX - 13;
      const cy = horizontal ? (delta < 0 ? endY - 33 : endY - 13) : ay;
      const way = horizontal ? (delta < 0 ? "up" : "down") : delta < 0 ? "left" : "right";
      // Chevron pointing along the lane axis in the move direction.
      const d = horizontal
        ? delta < 0
          ? `M${cx - 4},${cy + 2} L${cx},${cy - 2} L${cx + 4},${cy + 2}`
          : `M${cx - 4},${cy - 2} L${cx},${cy + 2} L${cx + 4},${cy - 2}`
        : delta < 0
          ? `M${cx + 2},${cy - 4} L${cx - 2},${cy} L${cx + 2},${cy + 4}`
          : `M${cx - 2},${cy - 4} L${cx + 2},${cy} L${cx - 2},${cy + 4}`;
      return (
        <g
          role="button"
          tabIndex={0}
          aria-label={`Move ${o.moveLabel} ${way}`}
          {...{ [`data-${o.kind}-move`]: delta < 0 ? "back" : "forward" }}
          data-screen-only
          className="cursor-pointer opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          style={{ outline: "none" }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            moveBlock(o.span, delta);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              moveBlock(o.span, delta);
            }
          }}
        >
          <rect x={cx - 9} y={cy - 9} width={18} height={18} rx={4} fill="transparent" />
          <path d={d} fill="none" stroke="var(--text)" strokeWidth={2} strokeLinecap="round" />
        </g>
      );
    };
    return (
      <g
        className={o.movable ? "group cursor-grab" : "group"}
        onPointerDown={(e) => o.movable && onHandlePointerDown(e, o.span)}
        tabIndex={o.movable ? 0 : -1}
        role="button"
        aria-label={`${o.label}. Use arrow keys to reorder.`}
        onKeyDown={(e) => {
          if (!o.movable) return;
          if (e.key === (horizontal ? "ArrowUp" : "ArrowLeft")) moveBlock(o.span, -1);
          if (e.key === (horizontal ? "ArrowDown" : "ArrowRight")) moveBlock(o.span, 1);
        }}
        style={{ outline: "none" }}
      >
        {o.children}
        {(canBack || canFwd) && (
          <rect
            data-screen-only
            className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            x={horizontal ? ax - 10 : endX - 44}
            y={horizontal ? endY - 44 : ay - 10}
            width={horizontal ? 20 : 40}
            height={horizontal ? 40 : 20}
            rx={6}
            fill="var(--surface)"
            stroke="var(--border)"
            style={{ pointerEvents: "none" }}
          />
        )}
        {canBack && moveButton(-1)}
        {canFwd && moveButton(1)}
      </g>
    );
  };

  const empty = !layout || layout.nodes.length === 0;
  const fade = focus?.mode === "highlight" ? focus.view : null;
  const teamFill = (t: Team) => resolveColour(t.colourIndex, theme).fill;
  const focusTeam = focus ? teams.find((t) => t.id === focus.teamId) : undefined;
  const neutral: EdgeLine[] = [{ stroke: "var(--edge)", marker: "url(#arrow)" }];
  const teamLine = (t: Team): EdgeLine => ({
    stroke: teamFill(t),
    marker: `url(#arrow-team-${t.id})`,
  });
  /** The teams that travel an edge; null when every team does (or there are no teams). */
  /** Teams a lane copy applies to; empty = every team. */
  const nodeTeams = (nodeId: string): string[] => nodeKind.get(nodeId)?.teamIds ?? [];
  const nodeInTeam = (nodeId: string, teamId: string) => {
    const ids = nodeTeams(nodeId);
    return ids.length === 0 || ids.includes(teamId);
  };
  const edgeTeams = (e: {
    from: string;
    to: string;
    sourceStepId: string;
    targetStepId: string;
  }): Team[] | null => {
    if (teams.length === 0) return null;
    const src = stepById.get(e.sourceStepId);
    if (!src) return null;
    let used: Team[];
    if (e.sourceStepId === e.targetStepId) used = teams.filter((t) => stepInTeam(src, t.id));
    else {
      const tgt = stepById.get(e.targetStepId);
      const link = src.next.find((l) => l.targetId === e.targetStepId);
      if (!tgt || !link) return null;
      used = linkTeams(src, link, tgt, teams);
    }
    // Both lane copies must apply to the team as well.
    used = used.filter((t) => nodeInTeam(e.from, t.id) && nodeInTeam(e.to, t.id));
    return used.length === teams.length ? null : used;
  };
  type EdgeRef = { from: string; to: string; sourceStepId: string; targetStepId: string };
  const edgeStyle = (
    e: EdgeRef,
    selected: boolean,
    dimmed: boolean,
  ): { lines: EdgeLine[]; width: number } => {
    if (selected)
      return {
        lines: [{ stroke: "var(--color-accent)", marker: "url(#arrow-selected)" }],
        width: 2.5,
      };
    if (fade && focusTeam && !dimmed) return { lines: [teamLine(focusTeam)], width: 2 };
    const used = edgeTeams(e);
    return used && used.length
      ? { lines: used.map(teamLine), width: 1.5 }
      : { lines: neutral, width: 1.5 };
  };
  const edgeDimmed = (e: EdgeRef) =>
    !!fade &&
    !(
      fade.stepIds.has(e.sourceStepId) &&
      fade.stepIds.has(e.targetStepId) &&
      (!focus || (nodeInTeam(e.from, focus.teamId) && nodeInTeam(e.to, focus.teamId))) &&
      (e.sourceStepId === e.targetStepId ||
        fade.linkKeys.has(`${e.sourceStepId}->${e.targetStepId}`))
    );

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full select-none overflow-hidden"
      style={{ background: "var(--bg)", touchAction: "none" }}
      data-testid="map"
      data-updating={updating}
      data-orientation={layout?.orientation}
    >
      <svg
        className="h-full w-full"
        onPointerDown={pz.onPointerDown}
        onPointerMove={(e) => {
          pz.onPointerMove(e);
          onHandlePointerMove(e);
        }}
        onPointerUp={(e) => {
          const moved = pz.onPointerUp();
          if (moved) userAdjusted.current = true;
          if (drag) {
            onHandlePointerUp();
            return;
          }
          if (moved) return;
          // Pointer capture means the click lands on the svg, so resolve the node ourselves.
          const hit = document
            .elementFromPoint(e.clientX, e.clientY)
            ?.closest<SVGElement>("[data-step-id]");
          const stepId = hit?.getAttribute("data-step-id") ?? null;
          if (stepId) selectionFromMap.current = true;
          onSelect(stepId);
        }}
        style={{ cursor: drag ? "grabbing" : "grab" }}
        role="img"
        aria-label={`Process map for ${process.name}`}
      >
        <defs>
          <marker
            id="arrow"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="8"
            markerHeight="8"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L10,5 L0,10 z" fill="var(--edge)" />
          </marker>
          <marker
            id="arrow-selected"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L10,5 L0,10 z" fill="var(--color-accent)" />
          </marker>
          {teams.map((t) => (
            <marker
              key={t.id}
              id={`arrow-team-${t.id}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L10,5 L0,10 z" fill={teamFill(t)} />
            </marker>
          ))}
          <pattern
            id="lane-stripe"
            patternUnits="userSpaceOnUse"
            width="8"
            height="8"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(0,0,0,0.18)" strokeWidth="1" />
          </pattern>
          <pattern id="lane-dot" patternUnits="userSpaceOnUse" width="6" height="6">
            <circle cx="3" cy="3" r="1" fill="rgba(0,0,0,0.25)" />
          </pattern>
        </defs>
        <g transform={`translate(${t.x}, ${t.y}) scale(${t.k})`}>
          {layout?.lanes.map((lane) => {
            const c = laneColour(lane.id);
            const i = laneIndex.get(lane.id) ?? 0;
            const span = { start: i, end: i };
            return (
              <g key={lane.id} data-lane-id={lane.id} opacity={inDrag(span) ? 0.6 : 1}>
                <rect
                  x={lane.x}
                  y={lane.y}
                  width={lane.width}
                  height={lane.height}
                  fill={withAlpha(c.fill, 0.09)}
                />
                <line
                  x1={horizontal ? lane.x : lane.x + lane.width}
                  y1={horizontal ? lane.y + lane.height : lane.y}
                  x2={lane.x + lane.width}
                  y2={lane.y + lane.height}
                  stroke="var(--border)"
                  strokeWidth={1}
                />
                {handle({
                  span,
                  label: `Lane ${laneName(lane.id)}`,
                  moveLabel: `lane ${laneName(lane.id)}`,
                  box: lane.header,
                  buttons: "outside",
                  kind: "lane",
                  movable: lane.id !== UNASSIGNED_LANE,
                  children: (
                    <Band
                      box={lane.header}
                      lines={lane.header.lines}
                      rotated={horizontal}
                      fill={c.fill}
                      textFill={c.text}
                      pattern={c.pattern}
                    />
                  ),
                })}
              </g>
            );
          })}
          {layout?.groups.map((g) => {
            const span = spanOfLanes(g.laneIds);
            return (
              <g
                key={g.key}
                data-group-id={g.unitId}
                data-group-column={g.column}
                opacity={inDrag(span) ? 0.6 : 1}
              >
                {handle({
                  span,
                  label: g.name,
                  moveLabel: g.name,
                  box: g,
                  buttons: "inside",
                  kind: "group",
                  movable: true,
                  children: (
                    <Band
                      box={g}
                      lines={g.lines}
                      rotated={horizontal}
                      fill="var(--surface)"
                      textFill="var(--text)"
                      stroke="var(--border-strong)"
                      tooltip={g.name}
                    />
                  ),
                })}
              </g>
            );
          })}
          {drop &&
            layout &&
            drop.to !== drop.from &&
            (() => {
              // A line where the dragged block would land.
              const [start, end] = extentOf(drop.siblings[drop.to]);
              const at = drop.to > drop.from ? end : start;
              const ref = layout.lanes[0];
              return (
                <line
                  data-drop-line
                  x1={horizontal ? ref.x : at}
                  y1={horizontal ? at : ref.y}
                  x2={horizontal ? ref.x + ref.width : at}
                  y2={horizontal ? at : ref.y + ref.height}
                  stroke="var(--color-accent)"
                  strokeWidth={3}
                />
              );
            })()}
          {(["line", "label"] as const).map((part) =>
            layout?.edges.map((route) => {
              const e = edgeById.get(route.id);
              if (!e) return null;
              const selected =
                !!selectedStepId &&
                (e.sourceStepId === selectedStepId || e.targetStepId === selectedStepId);
              const dimmed = edgeDimmed(e);
              const style = edgeStyle(e, selected, dimmed);
              return (
                <MapEdge
                  key={`${part}:${route.id}`}
                  edge={e}
                  route={route}
                  selected={selected}
                  mode={mode}
                  dimmed={dimmed}
                  lines={style.lines}
                  width={style.width}
                  part={part}
                />
              );
            }),
          )}
          {layout?.nodes.map((n) => {
            const ln = nodeKind.get(n.id);
            if (!ln) return null;
            const step = stepById.get(ln.stepId);
            const ownerColour = laneColour(ln.laneId);
            const colours: NodeColours = {
              owner: ownerColour,
              contributors: (annotations === "full" ? (step?.contributorIds ?? []) : [])
                .map((id) => partyById.get(id))
                .filter((p): p is Party => !!p)
                .map((p) => ({
                  id: p.id,
                  name: p.name,
                  colour: resolveColour(p.colourIndex, theme, p.colourOverride),
                })),
            };
            return (
              <MapNode
                key={n.id}
                node={n}
                layoutNode={ln}
                step={ln.kind === "fork" || ln.kind === "join" ? undefined : step}
                colours={colours}
                mode={mode}
                selected={!!step && step.id === selectedStepId}
                flags={step ? flags.get(step.id) : undefined}
                teamNames={step ? namesOf(ln.teamIds, teams) : []}
                teamColour={
                  step && ln.teamIds.length === 1
                    ? teams.filter((t) => t.id === ln.teamIds[0]).map(teamFill)[0]
                    : undefined
                }
                dimmed={
                  !!fade &&
                  (!fade.stepIds.has(ln.stepId) || (!!focus && !nodeInTeam(ln.id, focus.teamId)))
                }
                onSelect={(id) => {
                  selectionFromMap.current = true;
                  onSelect(id);
                }}
              />
            );
          })}
        </g>
        {/*
          Pinned lane titles. A second top-level group, drawn over the map, so
          steps and arrows slide underneath it; exports take the first group
          only and are unaffected. Each band sits at the leading edge of the
          view once its own title has scrolled off, and stops at the far end of
          its lane.
        */}
        {pinLanes &&
          layout &&
          layout.lanes.length > 0 &&
          (() => {
            // The titles and organisation boxes move as one block: from the
            // leading edge of the view, stopping at the far end of the lanes.
            const first = layout.lanes[0];
            const head = horizontal
              ? first.header.x + first.header.width
              : first.header.y + first.header.height;
            const edge = horizontal ? -t.x / t.k : -t.y / t.k;
            const far = (horizontal ? first.x + first.width : first.y + first.height) - head;
            const shift = Math.min(edge, far);
            if (shift <= 0) return null;
            const moved = <T extends { x: number; y: number; width: number; height: number }>(
              b: T,
            ) => ({
              x: b.x + (horizontal ? shift : 0),
              y: b.y + (horizontal ? 0 : shift),
              width: b.width,
              height: b.height,
            });
            return (
              <g
                data-pinned-lanes
                transform={`translate(${t.x}, ${t.y}) scale(${t.k})`}
                style={{ pointerEvents: "none" }}
              >
                {layout.lanes.map((lane) => {
                  const box = moved(lane.header);
                  const c = laneColour(lane.id);
                  return (
                    <g key={lane.id} data-pinned-lane={lane.id}>
                      <rect {...box} fill="var(--bg)" />
                      <Band
                        box={box}
                        lines={lane.header.lines}
                        rotated={horizontal}
                        fill={c.fill}
                        textFill={c.text}
                        pattern={c.pattern}
                      />
                      <line
                        x1={horizontal ? box.x : box.x + box.width}
                        y1={horizontal ? box.y + box.height : box.y}
                        x2={box.x + box.width}
                        y2={box.y + box.height}
                        stroke="var(--border)"
                        strokeWidth={1}
                      />
                    </g>
                  );
                })}
                {layout.groups.map((g) => (
                  <g key={g.key} data-pinned-group={g.unitId}>
                    <Band
                      box={moved(g)}
                      lines={g.lines}
                      rotated={horizontal}
                      fill="var(--surface)"
                      textFill="var(--text)"
                      stroke="var(--border-strong)"
                    />
                  </g>
                ))}
              </g>
            );
          })()}
      </svg>
      {empty && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-[var(--text-muted)]">
          Add steps in the table to see the map.
        </div>
      )}
      <div className="absolute right-3 bottom-3 flex items-center gap-1">
        {updating && <span className="mr-1 text-[11px] text-[var(--text-muted)]">updating…</span>}
        <button
          className="btn btn-icon"
          aria-label="Zoom out"
          onClick={() => {
            userAdjusted.current = true;
            pz.zoomOut();
          }}
        >
          −
        </button>
        <button
          className="btn btn-icon"
          aria-label="Zoom in"
          onClick={() => {
            userAdjusted.current = true;
            pz.zoomIn();
          }}
        >
          +
        </button>
        <button
          className="btn"
          aria-label="Fit to view"
          onClick={() => {
            userAdjusted.current = false;
            if (layout) fit(layout.width, layout.height);
          }}
        >
          Fit
        </button>
      </div>
    </div>
  );
}

/** A titled band: a lane title or an organisation box, its name running along the lane. */
function Band({
  box,
  lines,
  rotated,
  fill,
  textFill,
  pattern = "none",
  stroke,
  tooltip,
}: {
  box: { x: number; y: number; width: number; height: number };
  lines: string[];
  /** Text reads bottom-to-top (lanes stacked top to bottom). */
  rotated: boolean;
  fill: string;
  textFill: string;
  pattern?: ResolvedColour["pattern"];
  stroke?: string;
  tooltip?: string;
}) {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return (
    <>
      {tooltip && <title>{tooltip}</title>}
      <rect
        x={box.x}
        y={box.y}
        width={box.width}
        height={box.height}
        fill={fill}
        stroke={stroke}
        strokeWidth={stroke ? 1 : undefined}
      />
      {pattern !== "none" && (
        <rect
          x={box.x}
          y={box.y}
          width={box.width}
          height={box.height}
          fill={pattern === "stripe" ? "url(#lane-stripe)" : "url(#lane-dot)"}
        />
      )}
      <text
        x={cx}
        y={cy}
        transform={rotated ? `rotate(-90 ${cx} ${cy})` : undefined}
        textAnchor="middle"
        dominantBaseline="central"
        fontSize={12}
        fontWeight={600}
        fill={textFill}
        style={{ pointerEvents: "none" }}
      >
        {lines.map((line, li) => (
          <tspan key={li} x={cx} y={cy + (li - (lines.length - 1) / 2) * 14}>
            {line}
          </tspan>
        ))}
      </text>
    </>
  );
}
