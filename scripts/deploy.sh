#!/usr/bin/env bash
# Deploys one deployment: certificate (us-east-1), main stack, then the web app.
# DEPLOYMENT=<name> picks infra/deployments/<name>.json (default: kmr).
# Uses your current AWS credentials (e.g. AWS_PROFILE) for that deployment's account.
set -euo pipefail
cd "$(dirname "$0")/.."

export DEPLOYMENT="${DEPLOYMENT:-kmr}"
FILE="infra/deployments/$DEPLOYMENT.json"
if [[ ! -f "$FILE" ]]; then
  echo "No deployment $DEPLOYMENT: $FILE does not exist." >&2
  exit 1
fi
field() { node -p "require('./$FILE').$1"; }
ACCOUNT=$(field account)
REGION=$(field region)
PREFIX=$(field prefix)
echo "== deployment $DEPLOYMENT: https://$(field domainName) (stacks $PREFIX-certificate and $PREFIX in $ACCOUNT)"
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

echo "== $PREFIX-certificate (us-east-1)"
(cd infra && npx cdk deploy CertificateStack --require-approval "$APPROVAL")
CERT_ARN=$(aws cloudformation describe-stacks --region us-east-1 --stack-name "$PREFIX-certificate" \
  --query "Stacks[0].Outputs[?OutputKey=='CertificateArn'].OutputValue" --output text)

echo "== $PREFIX ($REGION)"
(cd infra && npx cdk deploy TrackerStack -c certificateArn="$CERT_ARN" --require-approval "$APPROVAL")
out() {
  aws cloudformation describe-stacks --region "$REGION" --stack-name "$PREFIX" \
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
