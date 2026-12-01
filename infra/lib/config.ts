import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * One deployment of the tracker: one web address, one AWS stack, one tracker.
 * Each lives in infra/deployments/<name>.json. Pick one with DEPLOYMENT=<name> (default: kmr).
 * Nothing else in the code knows the host name: the web app and the API use whatever address they are served from.
 */
export interface Deployment {
  name: string;
  account: string;
  region: string;
  /** The web address, e.g. tracker.aws.karman.dev. Its hosted zone must be in the same account. */
  domainName: string;
  hostedZoneId: string;
  zoneName: string;
  /** Every AWS resource name starts with this, e.g. "tracker" gives "tracker-data". Unique per account. */
  prefix: string;
  /** The id of the tracker in the table. */
  trackerId: string;
  /** Cognito hosted-login domain prefix; must be unique within the region. */
  cognitoDomainPrefix: string;
}

const dir = path.join(import.meta.dirname, '..', 'deployments');
const read = (name: string): Deployment => {
  const { $comment: _c, ...d } = JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8')) as Deployment & { $comment?: string };
  const host = d.domainName.toLowerCase();
  if (host !== d.zoneName && !host.endsWith(`.${d.zoneName}`)) throw new Error(`${name}: ${d.domainName} is not inside the zone ${d.zoneName}.`);
  return { ...d, name };
};
export const allDeployments = (): Deployment[] => readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => read(f.slice(0, -5)));

/** About the repository, the same for every deployment. */
export const repo = {
  /** Name prefix for the GitHub deploy role, which is shared by all deployments in an account. */
  prefix: 'tracker',
  localDevOrigin: 'http://localhost:5173',
  githubRepo: 'simonkarman/tracker',
  /**
   * The OIDC subject GitHub sends for main. Repos created after 15 July 2026 use the immutable
   * format with owner and repo ids: repo:<owner>@<owner_id>/<repo>@<repo_id>:ref:refs/heads/main
   * (ids from: gh api repos/simonkarman/tracker -q '.owner.id, .id').
   */
  githubSubject: 'repo:simonkarman@3499833/tracker@1475928121:ref:refs/heads/main',
} as const;

export const config = read(process.env.DEPLOYMENT ?? 'kmr');
export const domainName = config.domainName;
/** The record name inside the zone: undefined for the zone apex. */
export const recordName = domainName === config.zoneName ? undefined : domainName.slice(0, -(config.zoneName.length + 1));
export const n = (name: string) => `${config.prefix}-${name}`;
