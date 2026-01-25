#!/bin/bash

set -e

echo "Checking for kind cluster..."
if ! kind get clusters | grep -q "kind"; then
    echo "Creating kind cluster with port mappings..."
    cat <<EOF | kind create cluster --name kind --config=-
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
  kubeadmConfigPatches:
  - |
    kind: InitConfiguration
    nodeRegistration:
      kubeletExtraArgs:
        node-labels: "ingress-ready=true"
  extraPortMappings:
  - containerPort: 80
    hostPort: 8888
    protocol: TCP
  - containerPort: 443
    hostPort: 8889
    protocol: TCP
EOF
    echo "Waiting for cluster to be ready..."
    kubectl wait --for=condition=ready node --all --timeout=300s
else
    echo "Kind cluster already exists"
fi

echo "Setting kubectl context to kind cluster..."
kubectl config use-context kind-kind

echo "Verifying cluster connection..."
kubectl cluster-info

echo "Adding Helm repositories..."
helm repo add argo https://argoproj.github.io/argo-helm
helm repo add headlamp https://kubernetes-sigs.github.io/headlamp/
helm repo update

echo "Installing ArgoCD with Helm..."
kubectl create namespace argocd || true
helm upgrade --install argocd argo/argo-cd -n argocd \
  --set configs.params."server\.insecure"=true \
  --set configs.params."server\.basehref"="/argocd" \
  --set configs.params."server\.rootpath"="/argocd" \
  --set configs.params."server\.disable\.auth"=true \
  --set dex.enabled=false \
  --set notifications.enabled=false \
  --set applicationSet.enabled=false

echo "Waiting for ArgoCD to be ready..."
kubectl wait --for=condition=available --timeout=300s deployment/argocd-server -n argocd

echo "ArgoCD installed and authentication disabled"

echo "Installing Headlamp with Helm..."
helm upgrade --install headlamp headlamp/headlamp --namespace headlamp --create-namespace \
  --set config.inCluster=true \
  --set config.pluginsDir=/headlamp/plugins \
  --set config.baseURL=/headlamp

echo "Waiting for Headlamp to be ready..."
kubectl wait --for=condition=available --timeout=300s deployment/headlamp -n headlamp

echo "Headlamp installed successfully"

echo "Setting up basic authentication for Headlamp..."
kubectl create secret generic basic-auth -n headlamp --from-literal=auth='admin:$apr1$H6uskkkW$IgXLP6ewTrSuBkTrqE8wj/'

echo "Installing NGINX Ingress Controller..."
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/main/deploy/static/provider/kind/deploy.yaml

echo "Waiting for Ingress Controller to be ready..."
kubectl wait --namespace ingress-nginx \
  --for=condition=ready pod \
  --selector=app.kubernetes.io/component=controller \
  --timeout=300s

echo "Waiting for admission webhook to be ready..."
kubectl wait --namespace ingress-nginx \
  --for=condition=available deployment/ingress-nginx-controller \
  --timeout=300s
sleep 10

echo "Creating Ingress for ArgoCD..."
cat <<EOF | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: argocd-ingress
  namespace: argocd
  annotations:
    nginx.ingress.kubernetes.io/backend-protocol: "HTTP"
    nginx.ingress.kubernetes.io/use-regex: "true"
spec:
  ingressClassName: nginx
  rules:
  - http:
      paths:
      - path: /argocd
        pathType: Prefix
        backend:
          service:
            name: argocd-server
            port:
              number: 80
EOF

echo "Creating Ingress for Headlamp..."
cat <<EOF | kubectl apply -f -
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: headlamp-ingress
  namespace: headlamp
  annotations:
    nginx.ingress.kubernetes.io/auth-type: basic
    nginx.ingress.kubernetes.io/auth-secret: basic-auth
    nginx.ingress.kubernetes.io/auth-realm: 'Authentication Required - Headlamp'
spec:
  ingressClassName: nginx
  rules:
    - http:
        paths:
          - path: /headlamp/
            pathType: Prefix
            backend:
              service:
                name: headlamp
                port:
                  number: 80
EOF

echo "Ingress resources created successfully"

echo "Setup complete!"
echo "Access ArgoCD at: http://localhost:8888/argocd"
echo "Access Headlamp at: http://localhost:8888/headlamp/"
echo ""
echo "Headlamp Login credentials:"
echo "Username: admin"
echo "Password: password"
