# GitHub Runner Service Helm Chart

This Helm chart deploys the GitHub Actions runner service with management API to Kubernetes.

## Prerequisites

- Kubernetes 1.19+
- Helm 3.0+
- Docker image built and pushed to a registry

## Installation

### Build and Push Image

```bash
# Build the Docker image
docker build -t your-registry/github-runner-service:1.0.0 .

# Push to registry
docker push your-registry/github-runner-service:1.0.0
```

### Install the Chart

```bash
# Install with default values
helm install github-runner ./.helm

# Install with custom values
helm install github-runner ./.helm \
  --set image.repository=your-registry/github-runner-service \
  --set image.tag=1.0.0 \
  --set ingress.enabled=true \
  --set ingress.hosts[0].host=github-runner.example.com

# Install from a custom values file
helm install github-runner ./.helm -f custom-values.yaml
```

### Upgrade

```bash
helm upgrade github-runner ./.helm
```

### Uninstall

```bash
helm uninstall github-runner
```

## Configuration

The following table lists the configurable parameters and their default values:

| Parameter | Description | Default |
|-----------|-------------|---------|
| `replicaCount` | Number of replicas | `1` |
| `image.repository` | Image repository | `github-runner-service` |
| `image.tag` | Image tag | `latest` |
| `image.pullPolicy` | Image pull policy | `IfNotPresent` |
| `service.type` | Service type | `ClusterIP` |
| `service.port` | Service port | `3000` |
| `ingress.enabled` | Enable ingress | `false` |
| `ingress.className` | Ingress class name | `nginx` |
| `resources.limits.cpu` | CPU limit | `2000m` |
| `resources.limits.memory` | Memory limit | `4Gi` |
| `persistence.enabled` | Enable persistence | `false` |
| `persistence.size` | PVC size | `10Gi` |
| `autoscaling.enabled` | Enable HPA | `false` |

## Examples

### With Ingress

```yaml
# values-prod.yaml
image:
  repository: your-registry/github-runner-service
  tag: "1.0.0"

ingress:
  enabled: true
  className: nginx
  hosts:
    - host: github-runner.example.com
      paths:
        - path: /
          pathType: Prefix
  tls:
    - secretName: github-runner-tls
      hosts:
        - github-runner.example.com

env:
  - name: GITHUB_TOKEN
    valueFrom:
      secretKeyRef:
        name: github-credentials
        key: token
  - name: GITHUB_ORG
    value: "your-org"
```

### With Persistence

```yaml
persistence:
  enabled: true
  storageClass: "standard"
  size: 20Gi
```

### With Autoscaling

```yaml
autoscaling:
  enabled: true
  minReplicas: 2
  maxReplicas: 10
  targetCPUUtilizationPercentage: 70
```

## Creating GitHub Secrets

Before deploying, create a Kubernetes secret with your GitHub credentials:

```bash
kubectl create secret generic github-credentials \
  --from-literal=token=ghp_your_github_token
```

Then reference it in your values:

```yaml
env:
  - name: GITHUB_TOKEN
    valueFrom:
      secretKeyRef:
        name: github-credentials
        key: token
```

## Validation

Validate the chart:

```bash
# Lint the chart
helm lint ./.helm

# Dry run installation
helm install github-runner ./.helm --dry-run --debug

# Template the chart
helm template github-runner ./.helm
```
