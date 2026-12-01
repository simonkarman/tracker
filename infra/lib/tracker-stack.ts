import * as path from 'node:path';
import { CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import { CorsHttpMethod, HttpApi, HttpMethod, HttpStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Certificate } from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods, CachePolicy, CacheHeaderBehavior, CacheQueryStringBehavior, CacheCookieBehavior, Distribution, HttpVersion,
  OriginProtocolPolicy, OriginRequestPolicy, PriceClass, S3OriginAccessControl, Signing, ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { HttpOrigin, S3BucketOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import { OAuthScope, UserPool, UserPoolClient } from 'aws-cdk-lib/aws-cognito';
import { AttributeType, Billing, TableV2 } from 'aws-cdk-lib/aws-dynamodb';
import { Effect, ManagedPolicy, PolicyDocument, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import { Rule, Schedule } from 'aws-cdk-lib/aws-events';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { AaaaRecord, ARecord, HostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { config, domainName, n, recordName, repo } from './config.ts';

export interface TrackerStackProps extends StackProps { certificateArn: string }

const root = path.resolve(import.meta.dirname, '../..');

/**
 * Stack "<prefix>" (e.g. "tracker") for one deployment. Every AWS resource that has a name gets an explicit "<prefix>-*" name.
 * Below with the KMR deployment's names.
 *
 *   tracker.aws.karman.dev  ->  CloudFront
 *     /         -> S3 (the web app)
 *     /api/*    -> HTTP API -> tracker-api Lambda (Cognito JWT checked by API Gateway; everyone in tracker-users can sign in)
 *     /mcp      -> HTTP API -> tracker-mcp Lambda (harness key checked in the Lambda)
 *   every night: tracker-backup Lambda -> s3://tracker-backups-<account>/tracker-data/<date>.json.gz
 */
export class TrackerStack extends Stack {
  constructor(scope: Construct, id: string, props: TrackerStackProps) {
    super(scope, id, props);

    // ---------- data ----------
    const table = new TableV2(this, 'Table', {
      tableName: n('data'),
      partitionKey: { name: 'pk', type: AttributeType.STRING },
      sortKey: { name: 'sk', type: AttributeType.STRING },
      billing: Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
      timeToLiveAttribute: 'expiresAt', // removes deleted items 48 hours after deletion
      globalSecondaryIndexes: [{
        indexName: n('key-index'),
        partitionKey: { name: 'gsi1pk', type: AttributeType.STRING },
        sortKey: { name: 'gsi1sk', type: AttributeType.STRING },
      }],
    });

    // ---------- login for the web app ----------
    const webUrl = `https://${domainName}/`;
    const userPool = new UserPool(this, 'UserPool', {
      userPoolName: n('users'),
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      userInvitation: {
        emailSubject: 'You are invited to Tracker',
        emailBody: `<p>You can now sign in to Tracker at <a href="${webUrl}">${domainName}</a>.</p>`
          + '<p>Email: {username}<br>Temporary password: <b>{####}</b></p>'
          + '<p>On your first sign-in you choose your own password. The temporary password works for 7 days.</p>',
      },
      removalPolicy: RemovalPolicy.RETAIN,
    });
    userPool.addDomain('UserPoolDomain', { cognitoDomain: { domainPrefix: config.cognitoDomainPrefix } });
    const client = new UserPoolClient(this, 'WebClient', {
      userPool,
      userPoolClientName: n('web'),
      generateSecret: false,
      authFlows: {},
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [OAuthScope.OPENID, OAuthScope.EMAIL, OAuthScope.PROFILE],
        callbackUrls: [webUrl, `${repo.localDevOrigin}/`],
        logoutUrls: [webUrl, `${repo.localDevOrigin}/`],
      },
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(30),
    });

    // ---------- functions ----------
    const fn = (name: string, entry: string, opts: { statements: PolicyStatement[]; environment?: Record<string, string>; timeout?: Duration; memorySize?: number }) => {
      const logGroup = new LogGroup(this, `${pascal(name)}Logs`, {
        logGroupName: n(`${name}-logs`), retention: RetentionDays.THREE_MONTHS, removalPolicy: RemovalPolicy.DESTROY,
      });
      const role = new Role(this, `${pascal(name)}Role`, {
        roleName: n(`${name}-role`),
        assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
        managedPolicies: [ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')],
        inlinePolicies: { [n(`${name}-access`)]: new PolicyDocument({ statements: opts.statements }) },
      });
      return new NodejsFunction(this, `${pascal(name)}Function`, {
        functionName: n(name),
        entry: path.join(root, entry),
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        memorySize: opts.memorySize ?? 512,
        timeout: opts.timeout ?? Duration.seconds(15),
        role,
        logGroup,
        projectRoot: root,
        depsLockFilePath: path.join(root, 'package-lock.json'),
        environment: { TABLE_NAME: table.tableName, TRACKER_ID: config.trackerId, NODE_OPTIONS: '--enable-source-maps', ...opts.environment },
        bundling: { format: OutputFormat.ESM, target: 'node22', minify: true, sourceMap: true, mainFields: ['module', 'main'],
          banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
      });
    };
    const dataAccess = new PolicyStatement({
      effect: Effect.ALLOW,
      actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:Query', 'dynamodb:BatchWriteItem'],
      resources: [table.tableArn, `${table.tableArn}/index/*`],
    });
    const mcpFn = fn('mcp', 'packages/backend/src/mcp/handler.ts', { statements: [dataAccess] });

    // ---------- nightly backup: the whole table as one file in S3 ----------
    const backups = new Bucket(this, 'BackupBucket', {
      bucketName: n(`backups-${this.account}`),
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ id: n('backups-expire'), expiration: Duration.days(365) }],
    });
    const apiFn = fn('api', 'packages/backend/src/api/handler.ts', {
      // Backups and restores scan and rewrite the whole table, so give them time.
      timeout: Duration.seconds(29),
      memorySize: 1024,
      environment: { USER_POOL_ID: userPool.userPoolId, BACKUP_BUCKET: backups.bucketName },
      statements: [dataAccess, new PolicyStatement({
        effect: Effect.ALLOW, actions: ['cognito-idp:ListUsers', 'cognito-idp:AdminCreateUser'], resources: [userPool.userPoolArn],
      }),
      new PolicyStatement({ effect: Effect.ALLOW, actions: ['dynamodb:Scan'], resources: [table.tableArn] }),
      new PolicyStatement({ effect: Effect.ALLOW, actions: ['s3:ListBucket'], resources: [backups.bucketArn], conditions: { StringLike: { 's3:prefix': ['tracker-data/*'] } } }),
      new PolicyStatement({ effect: Effect.ALLOW, actions: ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'], resources: [backups.arnForObjects('tracker-data/*')] })],
    });

    const backupFn = fn('backup', 'packages/backend/src/backup/handler.ts', {
      timeout: Duration.minutes(2),
      memorySize: 256,
      environment: { BACKUP_BUCKET: backups.bucketName },
      statements: [
        new PolicyStatement({ effect: Effect.ALLOW, actions: ['dynamodb:Scan'], resources: [table.tableArn] }),
        new PolicyStatement({ effect: Effect.ALLOW, actions: ['s3:PutObject'], resources: [backups.arnForObjects('tracker-data/*')] }),
      ],
    });
    new Rule(this, 'NightlyBackupRule', {
      ruleName: n('nightly-backup'),
      description: 'tracker: back up tracker-data to S3 every night at 02:00 UTC',
      schedule: Schedule.cron({ minute: '0', hour: '2' }),
      targets: [new LambdaFunction(backupFn, { retryAttempts: 2 })],
    });

    // ---------- HTTP API ----------
    const api = new HttpApi(this, 'HttpApi', {
      apiName: n('http-api'),
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: [repo.localDevOrigin],
        allowHeaders: ['authorization', 'content-type'],
        allowMethods: [CorsHttpMethod.ANY],
        maxAge: Duration.hours(1),
      },
    });
    new HttpStage(this, 'DefaultStage', { httpApi: api, stageName: '$default', autoDeploy: true, throttle: { rateLimit: 20, burstLimit: 40 } });
    const authorizer = new HttpJwtAuthorizer('WebAuthorizer', `https://cognito-idp.${this.region}.amazonaws.com/${userPool.userPoolId}`, {
      authorizerName: n('web-authorizer'),
      jwtAudience: [client.userPoolClientId],
    });
    const apiIntegration = new HttpLambdaIntegration('ApiIntegration', apiFn);
    for (const method of [HttpMethod.GET, HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE]) {
      api.addRoutes({ path: '/api/{proxy+}', methods: [method], integration: apiIntegration, authorizer });
    }
    api.addRoutes({ path: '/mcp', methods: [HttpMethod.POST, HttpMethod.GET, HttpMethod.DELETE], integration: new HttpLambdaIntegration('McpIntegration', mcpFn) });

    // ---------- web app ----------
    const bucket = new Bucket(this, 'WebBucket', {
      bucketName: n(`web-${this.account}`),
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const oac = new S3OriginAccessControl(this, 'WebOriginAccessControl', { originAccessControlName: n('web-oac'), signing: Signing.SIGV4_ALWAYS });
    const apiCache = new CachePolicy(this, 'ApiCachePolicy', {
      cachePolicyName: n('api-no-cache'),
      comment: 'No caching; Authorization is in the key only so CloudFront forwards it',
      minTtl: Duration.seconds(0), defaultTtl: Duration.seconds(0), maxTtl: Duration.seconds(1),
      headerBehavior: CacheHeaderBehavior.allowList('Authorization'),
      queryStringBehavior: CacheQueryStringBehavior.all(),
      cookieBehavior: CacheCookieBehavior.none(),
    });
    const apiOrigin = new HttpOrigin(`${api.apiId}.execute-api.${this.region}.amazonaws.com`, { protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY });
    const apiBehavior = {
      origin: apiOrigin,
      viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: AllowedMethods.ALLOW_ALL,
      cachePolicy: apiCache,
      originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
    };
    const distribution = new Distribution(this, 'Distribution', {
      comment: n('web'),
      domainNames: [domainName],
      certificate: Certificate.fromCertificateArn(this, 'Certificate', props.certificateArn),
      defaultRootObject: 'index.html',
      priceClass: PriceClass.PRICE_CLASS_100,
      httpVersion: HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: S3BucketOrigin.withOriginAccessControl(bucket, { originAccessControl: oac }),
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: CachePolicy.CACHING_OPTIMIZED,
      },
      additionalBehaviors: { '/api/*': apiBehavior, '/mcp': apiBehavior },
    });
    Tags.of(distribution).add('Name', n('web'));

    const zone = HostedZone.fromHostedZoneAttributes(this, 'HostedZone', { hostedZoneId: config.hostedZoneId, zoneName: config.zoneName });
    const target = RecordTarget.fromAlias(new CloudFrontTarget(distribution));
    new ARecord(this, 'AliasRecord', { zone, recordName, target });
    new AaaaRecord(this, 'AliasRecordIpv6', { zone, recordName, target });

    // ---------- outputs (read by scripts/deploy.sh) ----------
    new CfnOutput(this, 'Url', { value: webUrl });
    new CfnOutput(this, 'McpUrl', { value: `https://${domainName}/mcp` });
    new CfnOutput(this, 'WebBucketName', { value: bucket.bucketName });
    new CfnOutput(this, 'BackupBucketName', { value: backups.bucketName });
    new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
    new CfnOutput(this, 'CognitoDomain', { value: `https://${config.cognitoDomainPrefix}.auth.${this.region}.amazoncognito.com` });
  }
}

const pascal = (s: string) => s.split('-').map((p) => p[0].toUpperCase() + p.slice(1)).join('');
