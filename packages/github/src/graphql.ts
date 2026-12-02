import { runGh } from './gh.js';

export class GitHubApiError extends Error {
  override name = 'GitHubApiError';
  constructor(
    message: string,
    /** Worth retrying: network failures, 5xx and rate limits. */
    readonly transient: boolean,
  ) {
    super(message);
  }
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface GraphQLClientOptions {
  /** `github.com` or a GitHub Enterprise host. */
  host: string;
  /** Defaults to `gh auth token --hostname <host>`. */
  token?: () => Promise<string>;
  fetch?: FetchFn;
}

const TIMEOUT_MS = 20_000;

/** Reads the token `gh` is logged in with, so no separate credentials are needed. */
export async function ghAuthToken(host: string): Promise<string> {
  const token = (await runGh(process.cwd(), ['auth', 'token', '--hostname', host])).trim();
  if (!token) throw new GitHubApiError(`gh has no token for ${host}; run \`gh auth login\``, false);
  return token;
}

/** Minimal GitHub API client (GraphQL plus the odd REST call) authenticated through the GitHub CLI. */
export class GitHubGraphQL {
  private token: Promise<string> | null = null;
  private readonly apiRoot: string;
  private readonly fetchFn: FetchFn;
  private readonly readToken: () => Promise<string>;

  constructor(options: GraphQLClientOptions) {
    this.apiRoot =
      options.host === 'github.com' ? 'https://api.github.com' : `https://${options.host}/api`;
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.readToken = options.token ?? (() => ghAuthToken(options.host));
  }

  async request<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.send(`${this.apiRoot}/graphql`, { query, variables });
    const payload = (await response.json()) as {
      data?: T;
      errors?: { message: string; type?: string }[];
    };
    if (payload.errors?.length) {
      throw new GitHubApiError(
        payload.errors.map((e) => e.message).join('; '),
        payload.errors.some((e) => e.type === 'RATE_LIMITED'),
      );
    }
    if (!payload.data) throw new GitHubApiError('GitHub returned no data', true);
    return payload.data;
  }

  /** POSTs JSON to a REST endpoint (`path` below the API root) and returns the response text. */
  async restText(path: string, body: unknown): Promise<string> {
    const restRoot = this.apiRoot.endsWith('/api') ? `${this.apiRoot}/v3` : this.apiRoot;
    return (await this.send(`${restRoot}${path}`, body)).text();
  }

  private async send(url: string, body: unknown): Promise<Response> {
    this.token ??= this.readToken().catch((error: unknown) => {
      this.token = null;
      throw error;
    });
    const token = await this.token;
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'POST',
        headers: {
          authorization: `bearer ${token}`,
          'content-type': 'application/json',
          'user-agent': 'graph-review',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new GitHubApiError(`GitHub request failed: ${(error as Error).message}`, true);
    }
    if (response.status === 401) this.token = null;
    if (!response.ok) {
      const transient = response.status >= 500 || response.status === 429 || isRateLimit(response);
      throw new GitHubApiError(
        `GitHub responded ${response.status} ${response.statusText}`,
        transient,
      );
    }
    return response;
  }
}

/** Secondary rate limits come back as 403 with a retry hint. */
function isRateLimit(response: Response): boolean {
  return (
    response.status === 403 &&
    (response.headers.has('retry-after') || response.headers.get('x-ratelimit-remaining') === '0')
  );
}
