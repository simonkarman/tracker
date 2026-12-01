import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import { CfnOIDCProvider, Effect, PolicyDocument, PolicyStatement, Role, WebIdentityPrincipal } from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import { allDeployments, repo } from './config.ts';

const n = (name: string) => `${repo.prefix}-${name}`;

export interface GithubStackProps extends StackProps {
  /** ARN of an existing GitHub OIDC provider in the account; one is created when left out. */
  existingOidcProviderArn?: string;
}

/**
 * Stack "tracker-github": lets the GitHub Actions workflow in simonkarman/tracker deploy,
 * using OIDC (no long-lived AWS keys in GitHub). Deploy this stack once by hand; the workflow
 * deploys the other two stacks.
 *
 * The role can only be assumed from the main branch of simonkarman/tracker. It deploys through
 * the CDK bootstrap roles, and can also do the few things the deploy script does outside CDK,
 * for every deployment in infra/deployments/ that lives in this account.
 */
export class GithubStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubStackProps) {
    super(scope, id, props);
    const host = 'token.actions.githubusercontent.com';
    const providerArn = props.existingOidcProviderArn
      ?? new CfnOIDCProvider(this, 'GithubOidcProvider', { url: `https://${host}`, clientIdList: ['sts.amazonaws.com'] }).attrArn;

    const account = this.account;
    const mine = allDeployments().filter((d) => d.account === account);
    const web = mine.map((d) => `arn:aws:s3:::${d.prefix}-web-${account}`);
    const role = new Role(this, 'DeployRole', {
      roleName: n('github-deploy'),
      description: 'tracker: GitHub Actions deploys from simonkarman/tracker main',
      maxSessionDuration: Duration.hours(1),
      assumedBy: new WebIdentityPrincipal(providerArn, {
        StringEquals: { [`${host}:aud`]: 'sts.amazonaws.com', [`${host}:sub`]: repo.githubSubject },
      }),
      inlinePolicies: {
        [n('github-deploy-access')]: new PolicyDocument({
          statements: [
            new PolicyStatement({ effect: Effect.ALLOW, actions: ['sts:AssumeRole'], resources: [`arn:aws:iam::${account}:role/cdk-hnb659fds-*`] }),
            new PolicyStatement({
              effect: Effect.ALLOW, actions: ['cloudformation:DescribeStacks'],
              resources: mine.flatMap((d) => [`arn:aws:cloudformation:*:${account}:stack/${d.prefix}/*`, `arn:aws:cloudformation:*:${account}:stack/${d.prefix}-certificate/*`]),
            }),
            new PolicyStatement({ effect: Effect.ALLOW, actions: ['s3:ListBucket'], resources: web }),
            new PolicyStatement({ effect: Effect.ALLOW, actions: ['s3:PutObject', 's3:DeleteObject'], resources: web.map((b) => `${b}/*`) }),
            new PolicyStatement({ effect: Effect.ALLOW, actions: ['cloudfront:CreateInvalidation'], resources: [`arn:aws:cloudfront::${account}:distribution/*`] }),
          ],
        }),
      },
    });
    new CfnOutput(this, 'DeployRoleArn', { value: role.roleArn });
  }
}
