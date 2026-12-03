import type { LayerInfo } from '@graph-review/core/protocol';
import { createContext, useContext, useMemo, type CSSProperties } from 'react';
import { useAction } from '../keymap/KeymapProvider.js';
import { usePersistentState } from './usePersistentState.js';

/**
 * Palette for layers without a configured color, assigned in config order. Each entry is a CSS
 * variable defined in `styles/graph.css` with a light and a dark theme value.
 */
export const LAYER_PALETTE_SIZE = 8;

export function paletteColor(index: number): string {
  const slot = ((index % LAYER_PALETTE_SIZE) + LAYER_PALETTE_SIZE) % LAYER_PALETTE_SIZE;
  return `var(--layer-${slot})`;
}

/** Layer name → CSS color: the configured color, else the palette color of its position. */
export function layerColors(layers: readonly LayerInfo[]): ReadonlyMap<string, string> {
  const colors = new Map<string, string>();
  layers.forEach((layer, index) => {
    if (!colors.has(layer.name)) colors.set(layer.name, layer.color ?? paletteColor(index));
  });
  return colors;
}

/** Layer highlighting as the UI applies it. */
export interface LayerHighlight {
  /** Configured layers in config (column) order. */
  layers: readonly LayerInfo[];
  /** Highlighting is switched on and there is something to highlight. */
  enabled: boolean;
  /** Color of a layer while highlighting is on; null when off, unknown or no layer. */
  colorOf(layer: string | null | undefined): string | null;
  toggle(): void;
}

export function layerHighlight(
  layers: readonly LayerInfo[],
  on: boolean,
  toggle: () => void,
): LayerHighlight {
  const colors = layerColors(layers);
  const enabled = on && layers.length > 0;
  return {
    layers,
    enabled,
    colorOf: (layer) => (enabled && layer ? (colors.get(layer) ?? null) : null),
    toggle,
  };
}

export const NO_LAYERS: LayerHighlight = layerHighlight([], false, () => {});

/**
 * Layer highlighting for the session's layers: the `layerHighlight` preference (on by default)
 * and the `L` key, bound only when layers are configured.
 */
export function useLayerHighlight(layers: readonly LayerInfo[] | undefined): LayerHighlight {
  const [on, setOn] = usePersistentState('layerHighlight', true);
  // Sessions are replaced on every change; keep the value stable while the layers are the same.
  const key = JSON.stringify(layers ?? []);
  const highlight = useMemo(
    () => layerHighlight(JSON.parse(key) as LayerInfo[], on, () => setOn(!on)),
    [key, on, setOn],
  );
  useAction('graph.toggleLayers', highlight.toggle, highlight.layers.length > 0);
  return highlight;
}

export const LayersContext = createContext<LayerHighlight>(NO_LAYERS);

export function useLayers(): LayerHighlight {
  return useContext(LayersContext);
}

/** Inline style that hands a layer color to the CSS (`var(--layer-color)`). */
export function layerStyle(color: string | null): CSSProperties | undefined {
  return color ? ({ '--layer-color': color } as CSSProperties) : undefined;
}
