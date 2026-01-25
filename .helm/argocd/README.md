# ArgoCD Application for GitHub Runner Service

This directory contains ArgoCD manifests to deploy the GitHub Runner Service using GitOps.

## Files

- **application.yaml**: ArgoCD Application manifest
- **repository-secret.yaml**: Optional Git repository credentials (for private repos)

## Prerequisites

1. ArgoCD installed in the cluster
2. GitHub Runner Helm chart in `.helm/` directory
3. Git repository with this code (update `repoURL` in application.yaml)

## Usage

### 1. Update the Repository URL

Edit `application.yaml` and update the `repoURL` field with your Git repository:

```yaml
source:
  repoURL: https://github.com/yourusername/yourrepo.git
```

### 2. (Optional) Configure Private Repository Access

If using a private repository, create credentials:

```bash
kubectl create secret generic github-runner-repo-secret \
  -n argocd \
  --from-literal=type=git \
  --from-literal=url=https://github.com/yourusername/yourrepo.git \
  --from-literal=username=your-username \
  --from-literal=password=your-personal-access-token
```

Or apply the provided secret template after updating credentials:

```bash
kubectl apply -f repository-secret.yaml
```

### 3. Create the github-runner-secrets Secret

Before deploying, ensure the secret exists in the target namespace:

```bash
kubectl create namespace github-runner
kubectl create secret generic github-runner-secrets \
  -n github-runner \
  --from-env-file=../.env
```

### 4. Deploy the ArgoCD Application

```bash
kubectl apply -f application.yaml
```

### 5. Verify Deployment

```bash
# Check ArgoCD Application status
kubectl get application github-runner-service -n argocd

# View in ArgoCD UI
# Navigate to https://your-argocd-url/applications/github-runner-service
```

## Configuration

The Application uses:
- **Namespace**: `github-runner` (created automatically)
- **Sync Policy**: Automated with self-healing and pruning enabled
- **Values**: From `.helm/values.yaml`

To override values, you can either:
1. Modify `.helm/values.yaml` in your Git repository
2. Add inline values in `application.yaml` under `spec.source.helm.values`

## Accessing the Application

Once deployed, the application will be available at:
- **URL**: https://dspdf.sys.utv/ghrunners/
- **Health Check**: https://dspdf.sys.utv/ghrunners/health

## Troubleshooting

```bash
# Check application sync status
argocd app get github-runner-service

# Check application logs
argocd app logs github-runner-service

# Manually sync if needed
argocd app sync github-runner-service

# Check pod status
kubectl get pods -n github-runner
```
