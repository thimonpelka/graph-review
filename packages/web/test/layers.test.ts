import type { FileNode } from '@graph-review/core';
import { describe, expect, it, vi } from 'vitest';
import { BAND, layerBands } from '../src/graph/bands.js';
import type { Layout } from '../src/graph/layout.js';
import { CARD, type Card, type GraphView } from '../src/graph/model.js';
import {
  layerColors,
  layerHighlight,
  layerStyle,
  LAYER_PALETTE_SIZE,
  NO_LAYERS,
  paletteColor,
} from '../src/lib/layers.js';

describe('layer colors', () => {
  const layers = [
    { name: 'web', color: null },
    { name: 'app', color: '#4c8bf5' },
    { name: 'domain', color: null },
  ];

  it('uses the configured color, else the palette slot of the layer position', () => {
    expect([...layerColors(layers)]).toEqual([
      ['web', 'var(--layer-0)'],
      ['app', '#4c8bf5'],
      ['domain', 'var(--layer-2)'],
    ]);
  });

  it('wraps the palette and keeps the first entry of a repeated name', () => {
    expect(paletteColor(LAYER_PALETTE_SIZE + 1)).toBe('var(--layer-1)');
    const colors = layerColors([
      { name: 'a', color: null },
      { name: 'a', color: 'red' },
    ]);
    expect(colors.get('a')).toBe('var(--layer-0)');
  });

  it('colors nothing while highlighting is off or no layers are configured', () => {
    const toggle = vi.fn();
    const on = layerHighlight(layers, true, toggle);
    expect(on.enabled).toBe(true);
    expect(on.colorOf('app')).toBe('#4c8bf5');
    expect(on.colorOf('unknown')).toBeNull();
    expect(on.colorOf(null)).toBeNull();
    expect(on.colorOf(undefined)).toBeNull();
    on.toggle();
    expect(toggle).toHaveBeenCalledOnce();

    const off = layerHighlight(layers, false, toggle);
    expect(off.enabled).toBe(false);
    expect(off.colorOf('web')).toBeNull();
    expect(off.layers).toHaveLength(3);

    expect(layerHighlight([], true, toggle).enabled).toBe(false);
    expect(NO_LAYERS.colorOf('web')).toBeNull();
  });

  it('hands the color to CSS as a custom property', () => {
    expect(layerStyle('teal')).toEqual({ '--layer-color': 'teal' });
    expect(layerStyle(null)).toBeUndefined();
  });
});

describe('layerBands', () => {
  function fileCard(path: string, layer: string | null, extra: Partial<FileNode> = {}): Card {
    const node: FileNode = {
      kind: 'file',
      id: path,
      path,
      changed: true,
      status: 'modified',
      additions: 1,
      deletions: 0,
      category: 'source',
      group: 'flow',
      layer,
      column: 0,
      entryPoint: false,
      language: 'csharp',
      symbolIds: [],
      collapsedInto: null,
      subject: null,
      preview: [],
      ...extra,
    };
    return {
      kind: 'file',
      id: path,
      node,
      rows: [],
      hiddenRows: 0,
      expanded: false,
      reviewed: false,
      width: CARD.width,
      height: 100,
    };
  }

  const layout = (
    positions: Record<string, [number, number]>,
    parents: Record<string, string> = {},
  ): Layout => ({
    positions: new Map(Object.entries(positions).map(([id, [x, y]]) => [id, { x, y }])),
    frames: [],
    parents: new Map(Object.entries(parents)),
  });

  it('spans each layer over its columns and the whole flow height', () => {
    const view: GraphView = {
      cards: [
        fileCard('page.tsx', 'web'),
        fileCard('Api.cs', 'web'),
        fileCard('Service.cs', 'app'),
        fileCard('Helper.cs', null),
        {
          kind: 'collapsed',
          id: 'chain',
          node: { kind: 'collapsed', id: 'chain', paths: ['x', 'y'], group: 'flow', column: 3 },
          width: CARD.collapsedWidth,
          height: CARD.collapsedHeight,
        },
        fileCard('Store.test.cs', 'domain', { group: 'test', column: null }),
      ],
      edges: [],
    };
    const bands = layerBands(
      view,
      layout(
        {
          'page.tsx': [0, 0],
          'Api.cs': [410, 300],
          'Service.cs': [820, 50],
          'Helper.cs': [1230, 0],
          chain: [1640, 600],
          'Store.test.cs': [16, 34],
        },
        { 'Store.test.cs': 'frame:test' },
      ),
      ['web', 'app', 'domain'],
    );
    const top = -BAND.label;
    const height = 600 + CARD.collapsedHeight + BAND.label + BAND.bottom;
    expect(bands).toEqual([
      {
        layer: 'web',
        x: -BAND.padding,
        y: top,
        width: 410 + CARD.width + 2 * BAND.padding,
        height,
      },
      {
        layer: 'app',
        x: 820 - BAND.padding,
        y: top,
        width: CARD.width + 2 * BAND.padding,
        height,
      },
    ]);
  });

  it('splits the padding where neighbouring layers would overlap', () => {
    const view: GraphView = { cards: [fileCard('a', 'one'), fileCard('b', 'two')], edges: [] };
    const gap = 40;
    const [one, two] = layerBands(view, layout({ a: [0, 0], b: [CARD.width + gap, 0] }), [
      'one',
      'two',
    ]);
    expect(one!.x + one!.width).toBe(CARD.width + gap / 2);
    expect(two!.x).toBe(CARD.width + gap / 2);
  });

  it('returns no bands without layered flow cards', () => {
    const view: GraphView = { cards: [fileCard('a', null), fileCard('b', 'gone')], edges: [] };
    expect(layerBands(view, layout({ a: [0, 0], b: [400, 0] }), ['one'])).toEqual([]);
  });
});
