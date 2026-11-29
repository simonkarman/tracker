/** Everything that ties this deployment to Simon's account. */
export const config = {
  account: '343891447419',
  region: 'eu-west-1',
  hostedZoneId: 'Z04126372F0B9TB37900L',
  zoneName: 'aws.karman.dev',
  subdomain: 'tracker',
  /** Every AWS resource name starts with this. */
  prefix: 'tracker',
  trackerId: 'kmr',
  /** Cognito hosted-login domain prefix; must be unique within the region. */
  cognitoDomainPrefix: 'tracker-simonkarman',
  localDevOrigin: 'http://localhost:5173',
  githubRepo: 'simonkarman/tracker',
  /**
   * The OIDC subject GitHub sends for main. Repos created after 15 July 2026 use the immutable
   * format with owner and repo ids: repo:<owner>@<owner_id>/<repo>@<repo_id>:ref:refs/heads/main
   * (ids from: gh api repos/simonkarman/tracker -q '.owner.id, .id').
   */
  githubSubject: 'repo:simonkarman@3499833/tracker@1475928121:ref:refs/heads/main',
} as const;

export const domainName = `${config.subdomain}.${config.zoneName}`;
export const n = (name: string) => `${config.prefix}-${name}`;
