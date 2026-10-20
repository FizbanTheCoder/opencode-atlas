'use client';

import { useEffect, useRef } from 'react';
import cytoscape, { type Core, type ElementDefinition, type StylesheetStyle } from 'cytoscape';
import dagre from 'cytoscape-dagre';
import { ALL_KINDS, KIND_STYLE, STATUS_COLOR, type CyElements } from '../../lib/atlas-client';

let dagreRegistered = false;
function ensureDagre() {
  if (dagreRegistered) return;
  cytoscape.use(dagre);
  dagreRegistered = true;
}

export interface RenderStats {
  /** add + dagre layout + first paint, ms */
  ms: number;
  /** breakdown of `ms`: element add (style resolution), dagre layout, first paint after layoutstop */
  addMs: number;
  layoutMs: number;
  paintMs: number;
  nodes: number;
  edges: number;
  /** cytoscape performance flags enabled (>200 edges / nodes) */
  lowDetail: boolean;
}

interface Props {
  elements: CyElements;
  selectedId: string | null;
  /** Bump to re-center the current selection (e.g. click in the Issues panel on an already selected node). */
  centerNonce: number;
  onSelect: (id: string | null) => void;
  onRendered?: (stats: RenderStats) => void;
  rankDir?: 'LR' | 'TB';
}

const LOW_DETAIL_EDGES = 200;

function nodeSize(invocations: number, maxInv: number): number {
  if (invocations <= 0 || maxInv <= 0) return 30;
  return Math.round(30 + 34 * Math.sqrt(invocations / maxInv));
}

function stylesheet(): StylesheetStyle[] {
  const styles: StylesheetStyle[] = [
    {
      selector: 'node',
      style: {
        label: 'data(label)',
        width: 'data(size)',
        height: 'data(size)',
        'font-size': 10,
        color: '#e2e8f0',
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 4,
        'text-wrap': 'ellipsis',
        'text-max-width': '120px',
        'text-background-color': '#0f172a',
        'text-background-opacity': 0.75,
        'text-background-padding': '2px',
        'text-background-shape': 'roundrectangle',
        'border-width': 1,
        'border-color': '#0f172a',
        'overlay-color': '#38bdf8',
        'transition-property': 'opacity',
        'transition-duration': 120,
      } as cytoscape.Css.Node,
    },
    {
      selector: 'node.group',
      style: {
        shape: 'round-rectangle',
        'background-color': '#1e293b',
        'background-opacity': 0.35,
        'border-color': '#334155',
        'border-width': 1,
        'border-style': 'solid',
        label: 'data(label)',
        'font-size': 12,
        'font-weight': 'bold',
        color: '#94a3b8',
        'text-valign': 'top',
        'text-halign': 'center',
        'text-margin-y': -4,
        'text-background-opacity': 0,
        padding: '18px',
      } as cytoscape.Css.Node,
    },
  ];
  for (const k of ALL_KINDS) {
    const s = KIND_STYLE[k];
    styles.push({
      selector: `node.${k}`,
      style: {
        shape: s.shape as cytoscape.Css.NodeShape,
        'background-color': s.color,
        ...(k === 'external' ? { 'border-color': '#94a3b8', 'border-width': 1, 'border-style': 'dashed', 'background-opacity': 0.4 } : {}),
      } as cytoscape.Css.Node,
    });
  }
  styles.push(
    { selector: 'node.cov-covered', style: { 'border-color': STATUS_COLOR.covered, 'border-width': 3, 'border-style': 'solid' } as cytoscape.Css.Node },
    { selector: 'node.cov-indirect', style: { 'border-color': STATUS_COLOR.indirect, 'border-width': 3, 'border-style': 'dashed' } as cytoscape.Css.Node },
    { selector: 'node.cov-stub', style: { 'border-color': STATUS_COLOR.stub, 'border-width': 2.5, 'border-style': 'dotted' } as cytoscape.Css.Node },
    { selector: 'node.cov-uncovered', style: { 'border-color': STATUS_COLOR.uncovered, 'border-width': 2.5, 'border-style': 'dashed' } as cytoscape.Css.Node },
    { selector: 'node.cov-failing', style: { 'border-color': STATUS_COLOR.failing, 'border-width': 4, 'border-style': 'double' } as cytoscape.Css.Node },
    { selector: 'node.sev-error', style: { 'underlay-color': STATUS_COLOR.error, 'underlay-opacity': 0.45, 'underlay-padding': 6 } as cytoscape.Css.Node },
    { selector: 'node.sev-warning', style: { 'underlay-color': STATUS_COLOR.warning, 'underlay-opacity': 0.35, 'underlay-padding': 5 } as cytoscape.Css.Node },
    { selector: 'node.sev-info', style: { 'underlay-color': STATUS_COLOR.info, 'underlay-opacity': 0.2, 'underlay-padding': 4 } as cytoscape.Css.Node },
    { selector: 'node.match', style: { 'outline-color': '#38bdf8', 'outline-width': 3, 'outline-opacity': 0.9 } as unknown as cytoscape.Css.Node },
    { selector: 'node:selected', style: { 'overlay-opacity': 0.25, 'overlay-padding': 6 } as cytoscape.Css.Node },
    { selector: 'node.faded', style: { opacity: 0.22 } as cytoscape.Css.Node },
    {
      selector: 'edge',
      style: {
        'curve-style': 'bezier',
        width: 1.5,
        'line-color': STATUS_COLOR.staticEdge,
        'line-opacity': 0.75,
        'target-arrow-shape': 'triangle',
        'target-arrow-color': STATUS_COLOR.staticEdge,
        'arrow-scale': 0.8,
        label: '',
        'font-size': 8,
        color: '#94a3b8',
        'text-background-color': '#0f172a',
        'text-background-opacity': 0.8,
        'text-background-padding': '1px',
        'text-rotation': 'autorotate',
        'overlay-color': '#38bdf8',
      } as cytoscape.Css.Edge,
    },
    { selector: 'edge.mentions', style: { 'line-style': 'dashed', 'line-dash-pattern': [2, 4], 'line-opacity': 0.4 } as cytoscape.Css.Edge },
    { selector: 'edge.reads, edge.writes', style: { 'line-opacity': 0.5 } as cytoscape.Css.Edge },
    { selector: 'edge.src-llm', style: { 'line-style': 'dashed', 'line-dash-pattern': [6, 4], 'line-color': STATUS_COLOR.llmEdge, 'target-arrow-color': STATUS_COLOR.llmEdge } as cytoscape.Css.Edge },
    { selector: 'edge.src-runtime', style: { 'line-style': 'dotted', width: 2.5, 'line-color': STATUS_COLOR.runtimeEdge, 'target-arrow-color': STATUS_COLOR.runtimeEdge, 'line-opacity': 1 } as cytoscape.Css.Edge },
    { selector: 'edge.never-invoked', style: { 'line-color': STATUS_COLOR.neverInvokedEdge, 'target-arrow-color': STATUS_COLOR.neverInvokedEdge, 'line-opacity': 0.9, width: 1 } as cytoscape.Css.Edge },
    { selector: 'edge.hover, edge:selected', style: { label: 'data(kind)', width: 3, 'line-opacity': 1, 'z-index': 10 } as cytoscape.Css.Edge },
    { selector: 'edge.faded', style: { opacity: 0.12 } as cytoscape.Css.Edge },
  );
  return styles;
}

/** cytoscape + dagre canvas. Layout is layered left→right: orchestrators → subagents → skills/scripts. */
export default function GraphCanvas({ elements, selectedId, centerNonce, onSelect, onRendered, rankDir = 'TB' }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<Core | null>(null);
  const onSelectRef = useRef(onSelect);
  const onRenderedRef = useRef(onRendered);
  onSelectRef.current = onSelect;
  onRenderedRef.current = onRendered;

  // init once
  useEffect(() => {
    if (!containerRef.current) return;
    ensureDagre();
    const cy = cytoscape({
      container: containerRef.current,
      style: stylesheet(),
      wheelSensitivity: 0.75, // 3x the former 0.25: the wheel zoomed too slowly
      minZoom: 0.1,
      maxZoom: 3,
      boxSelectionEnabled: false,
      autounselectify: false,
    });
    cy.on('tap', 'node', (evt) => {
      const n = evt.target;
      if (n.hasClass('group')) return;
      onSelectRef.current(n.id());
    });
    cy.on('tap', (evt) => {
      if (evt.target === cy) onSelectRef.current(null);
    });
    cy.on('mouseover', 'edge', (evt) => evt.target.addClass('hover'));
    cy.on('mouseout', 'edge', (evt) => evt.target.removeClass('hover'));
    cy.on('mouseover', 'node', () => {
      if (containerRef.current) containerRef.current.style.cursor = 'pointer';
    });
    cy.on('mouseout', 'node', () => {
      if (containerRef.current) containerRef.current.style.cursor = 'default';
    });
    cyRef.current = cy;
    return () => {
      cy.destroy();
      cyRef.current = null;
    };
  }, []);

  // elements → add + layout (measured)
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    const t0 = performance.now();
    const lowDetail = elements.edges.length > LOW_DETAIL_EDGES || elements.nodes.length > LOW_DETAIL_EDGES;
    const maxInv = elements.nodes.reduce((m, n) => Math.max(m, n.data.invocations), 0);
    const defs: ElementDefinition[] = [
      ...elements.nodes.map((n) => ({ group: 'nodes' as const, data: { ...n.data, size: n.data.isGroup ? 30 : nodeSize(n.data.invocations, maxInv) }, classes: n.classes })),
      ...elements.edges.map((e) => ({ group: 'edges' as const, data: { ...e.data }, classes: e.classes })),
    ];
    cy.batch(() => {
      cy.elements().remove();
      cy.add(defs);
    });
    const tAdd = performance.now();
    let tLayout = tAdd;
    // Renderer-level detail switches (brief §6): only when the graph is big.
    (cy as unknown as { renderer(): { hideEdgesOnViewport?: boolean; textureOnViewport?: boolean } }).renderer().hideEdgesOnViewport = lowDetail;
    (cy as unknown as { renderer(): { hideEdgesOnViewport?: boolean; textureOnViewport?: boolean } }).renderer().textureOnViewport = lowDetail;
    const layout = cy.layout({
      name: 'dagre',
      rankDir,
      nodeSep: 18,
      rankSep: 70,
      edgeSep: 10,
      ranker: 'tight-tree', // 4× faster than network-simplex with compound nodes (300 nodes: ~125 ms vs ~550 ms headless)
      fit: true,
      padding: 24,
      animate: false,
      nodeDimensionsIncludeLabels: false, // label measurement doubles layout time on 300 nodes; labels sit below nodes anyway
    } as unknown as cytoscape.LayoutOptions);
    layout.one('layoutstop', () => {
      tLayout = performance.now();
      requestAnimationFrame(() => {
        const tPaint = performance.now();
        onRenderedRef.current?.({
          ms: Math.round(tPaint - t0),
          addMs: Math.round(tAdd - t0),
          layoutMs: Math.round(tLayout - tAdd),
          paintMs: Math.round(tPaint - tLayout),
          nodes: elements.nodes.filter((n) => !n.data.isGroup).length,
          edges: elements.edges.length,
          lowDetail,
        });
      });
    });
    layout.run();
  }, [elements, rankDir]);

  // selection + neighbourhood highlighting + centering
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;
    cy.elements().unselect().removeClass('faded');
    if (!selectedId) return;
    const node = cy.$id(selectedId);
    if (node.empty()) return;
    node.select();
    const hood = node.closedNeighborhood();
    cy.elements().not(hood).not('.group').addClass('faded');
    const ext = cy.extent();
    const p = node.position();
    const inside = p.x > ext.x1 && p.x < ext.x2 && p.y > ext.y1 && p.y < ext.y2;
    if (!inside || centerNonce > 0) {
      cy.animate({ center: { eles: node }, zoom: Math.max(cy.zoom(), 1) }, { duration: 250 });
    }
  }, [selectedId, centerNonce, elements]);

  return <div ref={containerRef} style={{ width: '100%', height: '100%', backgroundColor: '#0b1220', borderRadius: '0.5rem' }} role="img" aria-label="Atlas graph" />;
}
