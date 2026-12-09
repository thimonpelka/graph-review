import type { SymbolId } from '../model/symbol.js';
import type { WireGraph } from './graph-wire.js';

/** Where a card of the impact view sits relative to the focus. */
export type ImpactDirection = 'focus' | 'up' | 'down';

/** Impact-view facts about one card (file node) of an impact graph. */
export interface ImpactNodeInfo {
  /**
   * Signed depth: negative for callers (`-2` = two steps up), 0 for the focus, positive for
   * callees. Free hops (interfaces, generated files) do not count.
   */
  distance: number;
  direction: ImpactDirection;
  /** A generated file or an interface the path only passes through; drawn slim and dimmed. */
  passThrough: boolean;
  /** Symbols of the file the traversal reached (on a path from or to a seed), in source order. */
  symbols: SymbolId[];
  /**
   * Neighbouring files not shown (cut by the depth or the card budget), counted per direction:
   * callers for the focus and caller cards, callees for the focus and callee cards.
   */
  stubs: { callers: number; callees: number };
}

/** Metadata of an impact graph; the graph itself is a {@link ReviewGraph}. */
export interface ImpactMeta {
  focus: { path: string; symbolId: SymbolId | null };
  /** Symbols the traversal started from. */
  seeds: SymbolId[];
  /** The focused file is changed but no changed symbol was found, so the whole file is used. */
  fallback: boolean;
  /** Text to show for the fallback; null otherwise. */
  note: string | null;
  /** The depths and toggles the graph was computed with. */
  up: number;
  down: number;
  typeUses: boolean;
  guesses: boolean;
  /** Keyed by file path; one entry per node of the graph. */
  nodes: Record<string, ImpactNodeInfo>;
  /** Cards shown (including the focus and the tests). */
  shown: number;
  /** Files reached within the depths, before the card budget (including the focus and the tests). */
  total: number;
  /** Test files reached upstream (shown or not). */
  tests: number;
}

/** Query of `GET /api/impact`; absent depths and toggles take the config / UI defaults. */
export interface ImpactQuery {
  changeSet: string;
  path: string;
  symbol?: string;
  up?: string;
  down?: string;
  typeUses?: 'true' | 'false';
  guesses?: 'true' | 'false';
}

export interface ImpactResponse {
  changeSetId: string;
  /** Compact form; {@link decodeGraph} turns it into a {@link ReviewGraph}. */
  graph: WireGraph;
  impact: ImpactMeta;
}
