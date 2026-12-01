import { App, Tags } from 'aws-cdk-lib';
import { CertificateStack } from '../lib/certificate-stack.ts';
import { TrackerStack } from '../lib/tracker-stack.ts';
import { GithubStack } from '../lib/github-stack.ts';
import { config, n, repo } from '../lib/config.ts';

const app = new App();
Tags.of(app).add('project', config.prefix);

new CertificateStack(app, 'CertificateStack', {
  stackName: n('certificate'),
  env: { account: config.account, region: 'us-east-1' },
  description: 'tracker: TLS certificate for CloudFront',
});

// One deployment per run: DEPLOYMENT=<name> picks infra/deployments/<name>.json (default kmr).
// The deploy script passes the certificate's ARN after deploying tracker-certificate.
const certificateArn = app.node.tryGetContext('certificateArn') as string | undefined;
new TrackerStack(app, 'TrackerStack', {
  stackName: config.prefix,
  env: { account: config.account, region: config.region },
  description: 'tracker: web app, MCP server, API, data',
  terminationProtection: true,
  certificateArn: certificateArn ?? `arn:aws:acm:us-east-1:${config.account}:certificate/PASS-certificateArn-CONTEXT`,
});

// Deployed once by hand (cdk deploy GithubStack); lets GitHub Actions deploy the two stacks above.
new GithubStack(app, 'GithubStack', {
  stackName: `${repo.prefix}-github`,
  env: { account: config.account, region: config.region },
  description: 'tracker: GitHub Actions deploy role (OIDC)',
  terminationProtection: true,
  existingOidcProviderArn: app.node.tryGetContext('githubOidcProviderArn') as string | undefined,
});
