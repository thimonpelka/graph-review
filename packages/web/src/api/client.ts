import type { ApiEndpoints, ApiError, ApiRoute } from '@graph-review/core/protocol';

type Endpoint<R extends ApiRoute> = ApiEndpoints[R];

export interface RequestArgs<R extends ApiRoute> {
  query?: Endpoint<R>['query'];
  body?: Endpoint<R>['body'];
  /** Lets the request finish after the window closed (small bodies only, see `fetch`). */
  keepalive?: boolean;
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

/** Typed call of a server endpoint declared in the shared protocol. */
export async function api<R extends ApiRoute>(
  route: R,
  args: RequestArgs<R> = {},
): Promise<Endpoint<R>['response']> {
  const [method, path] = route.split(' ') as [string, string];
  const query = args.query ? `?${new URLSearchParams(args.query as Record<string, string>)}` : '';
  const response = await fetch(`${path}${query}`, {
    method,
    headers: args.body ? { 'content-type': 'application/json' } : {},
    body: args.body ? JSON.stringify(args.body) : null,
    keepalive: args.keepalive ?? false,
  });
  const payload: unknown = await response.json();
  if (!response.ok) {
    const error = payload as ApiError;
    throw new ApiRequestError(error.message, response.status, error.error);
  }
  return payload as Endpoint<R>['response'];
}
