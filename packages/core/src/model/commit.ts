export interface Person {
  name: string;
  email: string;
  /** ISO-8601 timestamp. */
  date: string;
}

export interface CommitInfo {
  sha: string;
  parents: string[];
  subject: string;
  body: string;
  author: Person;
  committer: Person;
  isMerge: boolean;
  /** Merge commit that brings the base branch into the head branch; hidden by default. */
  bringsBase: boolean;
}
