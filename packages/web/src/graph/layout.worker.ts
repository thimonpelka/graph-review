import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js';

export interface LayoutRequest {
  graph: ElkNode;
}

export type LayoutResponse =
  { positions: Record<string, { x: number; y: number }> } | { error: string };

const elk = new ELK();

self.onmessage = (message: MessageEvent<LayoutRequest>) => {
  const { graph } = message.data;
  elk.layout(graph).then(
    (result) => {
      const positions: Record<string, { x: number; y: number }> = {};
      for (const child of result.children ?? []) {
        positions[child.id] = { x: child.x ?? 0, y: child.y ?? 0 };
      }
      self.postMessage({ positions } satisfies LayoutResponse);
    },
    (error: unknown) => self.postMessage({ error: String(error) } satisfies LayoutResponse),
  );
};
