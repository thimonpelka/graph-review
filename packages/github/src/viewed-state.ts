import type { PullRequestInfo, RemoteViewedState } from '@graph-review/core';
import { GhError } from './gh.js';
import { GitHubGraphQL, type GraphQLClientOptions } from './graphql.js';

export interface PullRequestRef {
  host: string;
  owner: string;
  name: string;
  number: number;
}

export interface RemoteViewedFiles {
  /** GraphQL node id of the pull request, needed for writes. */
  pullRequestId: string;
  files: Map<string, RemoteViewedState>;
}

/** GitHub's per-file "Viewed" checkbox of the authenticated user; faked in tests. */
export interface ViewedStateClient {
  fetchViewedState(pr: PullRequestRef): Promise<RemoteViewedFiles>;
  setViewed(pullRequestId: string, path: string, viewed: boolean): Promise<void>;
}

/** Host, owner and repository of a PR from its web URL (`https://<host>/<owner>/<repo>/pull/<n>`). */
export function pullRequestRef(pr: PullRequestInfo): PullRequestRef {
  const url = new URL(pr.url);
  const [owner, name, kind] = url.pathname.split('/').filter(Boolean);
  if (!owner || !name || kind !== 'pull') throw new GhError(`unexpected PR URL ${pr.url}`);
  return { host: url.host, owner, name, number: pr.number };
}

const FILES_QUERY = `query ($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      files(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { path viewerViewedState }
      }
    }
  }
}`;

const MARK = `mutation ($id: ID!, $path: String!) {
  markFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId }
}`;

const UNMARK = `mutation ($id: ID!, $path: String!) {
  unmarkFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId }
}`;

interface FilesPage {
  repository: {
    pullRequest: {
      id: string;
      files: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: { path: string; viewerViewedState: 'VIEWED' | 'UNVIEWED' | 'DISMISSED' }[];
      };
    } | null;
  } | null;
}

/** {@link ViewedStateClient} over the GraphQL API. */
export class GitHubViewedStateClient implements ViewedStateClient {
  private readonly clients = new Map<string, GitHubGraphQL>();
  private readonly hosts = new Map<string, string>();

  constructor(private readonly options: Omit<GraphQLClientOptions, 'host'> = {}) {}

  async fetchViewedState(pr: PullRequestRef): Promise<RemoteViewedFiles> {
    const client = this.client(pr.host);
    const files = new Map<string, RemoteViewedState>();
    let after: string | null = null;
    let pullRequestId: string;
    do {
      const page: FilesPage = await client.request<FilesPage>(FILES_QUERY, {
        owner: pr.owner,
        name: pr.name,
        number: pr.number,
        after,
      });
      const pull = page.repository?.pullRequest;
      if (!pull) throw new GhError(`PR ${pr.owner}/${pr.name}#${pr.number} not found`);
      pullRequestId = pull.id;
      for (const node of pull.files.nodes) {
        files.set(node.path, node.viewerViewedState.toLowerCase() as RemoteViewedState);
      }
      after = pull.files.pageInfo.hasNextPage ? pull.files.pageInfo.endCursor : null;
    } while (after);
    this.hosts.set(pullRequestId, pr.host);
    return { pullRequestId, files };
  }

  async setViewed(pullRequestId: string, path: string, viewed: boolean): Promise<void> {
    const host = this.hosts.get(pullRequestId);
    if (!host) throw new GhError(`unknown pull request ${pullRequestId}; fetch its state first`);
    await this.client(host).request(viewed ? MARK : UNMARK, { id: pullRequestId, path });
  }

  private client(host: string): GitHubGraphQL {
    let client = this.clients.get(host);
    if (!client) {
      client = new GitHubGraphQL({ ...this.options, host });
      this.clients.set(host, client);
    }
    return client;
  }
}
