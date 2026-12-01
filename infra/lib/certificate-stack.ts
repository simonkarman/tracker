import { CfnOutput, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import { Certificate, CertificateValidation } from 'aws-cdk-lib/aws-certificatemanager';
import { HostedZone } from 'aws-cdk-lib/aws-route53';
import type { Construct } from 'constructs';
import { config, domainName, n } from './config.ts';

/**
 * Stack "<prefix>-certificate" in us-east-1: the TLS certificate CloudFront needs.
 * Its ARN is passed to the main stack by the deploy script, so no cross-region
 * custom resources (with generated names) are needed.
 */
export class CertificateStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    const zone = HostedZone.fromHostedZoneAttributes(this, 'HostedZone', { hostedZoneId: config.hostedZoneId, zoneName: config.zoneName });
    const cert = new Certificate(this, 'Certificate', { domainName, validation: CertificateValidation.fromDns(zone) });
    Tags.of(cert).add('Name', n('certificate'));
    new CfnOutput(this, 'CertificateArn', { value: cert.certificateArn });
  }
}
