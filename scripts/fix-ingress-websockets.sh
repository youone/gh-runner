#!/bin/bash
# Fix for WebSocket connection delays in nginx ingress controller
# This configures upstream keepalive to maintain persistent connections

echo "Configuring nginx ingress controller for WebSocket performance..."

kubectl -n ingress-nginx patch configmap ingress-nginx-controller --type merge -p '{
  "data": {
    "upstream-keepalive-connections": "1000",
    "upstream-keepalive-requests": "10000",
    "upstream-keepalive-timeout": "60",
    "keep-alive": "75",
    "keep-alive-requests": "10000"
  }
}'

echo "Restarting ingress controller to apply changes..."
kubectl -n ingress-nginx rollout restart deployment ingress-nginx-controller

echo "Waiting for ingress controller to be ready..."
kubectl -n ingress-nginx rollout status deployment ingress-nginx-controller

echo "✅ Ingress controller configured for WebSocket performance"
