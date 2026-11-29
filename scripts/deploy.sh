#!/usr/bin/env bash
# Deploys everything: certificate (us-east-1), main stack (eu-west-1), then the web app.
# Uses your current AWS credentials (e.g. AWS_PROFILE) for account 343891447419.
set -euo pipefail
cd "$(dirname "$0")/.."

ACCOUNT=343891447419
REGION=eu-west-1
caller=$(aws sts get-caller-identity --query Account --output text)
if [[ "$caller" != "$ACCOUNT" ]]; then
  echo "These credentials are for account $caller, not $ACCOUNT." >&2
  exit 1
fi

# Install exactly what package-lock.json says, so new dependencies never break a deploy.
npm ci --no-audit --no-fund
npm test
npm run typecheck

# Ask before broadening IAM when run by hand; never ask in CI.
APPROVAL=broadening
if [[ "${CI:-}" == "true" ]]; then APPROVAL=never; fi

echo "== tracker-certificate (us-east-1)"
(cd infra && npx cdk deploy CertificateStack --require-approval "$APPROVAL")
CERT_ARN=$(aws cloudformation describe-stacks --region us-east-1 --stack-name tracker-certificate \
  --query "Stacks[0].Outputs[?OutputKey=='CertificateArn'].OutputValue" --output text)

echo "== tracker ($REGION)"
(cd infra && npx cdk deploy TrackerStack -c certificateArn="$CERT_ARN" --require-approval "$APPROVAL")
out() {
  aws cloudformation describe-stacks --region "$REGION" --stack-name tracker \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}

echo "== web app"
npm run build:web
cat > packages/web/dist/config.json <<JSON
{
  "apiBase": "",
  "cognitoDomain": "$(out CognitoDomain)",
  "clientId": "$(out UserPoolClientId)"
}
JSON
aws s3 sync packages/web/dist "s3://$(out WebBucketName)" --delete --region "$REGION"
aws cloudfront create-invalidation --distribution-id "$(out DistributionId)" --paths '/*' --query Invalidation.Id --output text

echo "Done: $(out Url)  (MCP: $(out McpUrl))"
