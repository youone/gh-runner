#!/bin/bash

echo "Refreshing dspdf-kind cluster credentials..."

# Pull fresh credentials from remote server (read-only)
ssh dspdf.sys.utv "kubectl config view --raw --minify --context=kind-kind" > /tmp/fresh-remote.yaml

# Transform to use dspdf-kind naming and correct server URL
cat /tmp/fresh-remote.yaml | \
  sed 's/name: kind-kind/name: dspdf-kind/g' | \
  sed 's/cluster: kind-kind/cluster: dspdf-kind/g' | \
  sed 's/user: kind-kind/user: dspdf-kind/g' | \
  sed 's|server: https://0.0.0.0:6443|server: https://dspdf.sys.utv:6443|g' > /tmp/dspdf-updated.yaml

# Remove old dspdf-kind entries if they exist
kubectl config delete-context dspdf-kind 2>/dev/null
kubectl config delete-cluster dspdf-kind 2>/dev/null
kubectl config delete-user dspdf-kind 2>/dev/null

# Merge with existing config
KUBECONFIG=~/.kube/config:/tmp/dspdf-updated.yaml kubectl config view --flatten > /tmp/merged-new.yaml
cp /tmp/merged-new.yaml ~/.kube/config

# Set insecure-skip-tls-verify since the cert doesn't have dspdf.sys.utv as SAN
kubectl config set-cluster dspdf-kind --insecure-skip-tls-verify=true

# Test connection
echo ""
echo "Testing connection to dspdf-kind..."
kubectl --context=dspdf-kind get nodes

echo ""
echo "✓ dspdf-kind credentials refreshed successfully"
