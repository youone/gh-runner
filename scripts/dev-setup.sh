#!/bin/bash

echo "Installing build tools and dependencies..."

# Detect OS
if [[ "$OSTYPE" == "linux-gnu"* ]]; then
    # Ubuntu/Debian
    if command -v apt-get &> /dev/null; then
        sudo apt-get update
        sudo apt-get install -y build-essential nginx gh
    # Fedora/RHEL/CentOS
    elif command -v yum &> /dev/null; then
        sudo yum install -y gcc gcc-c++ make nginx gh
    elif command -v dnf &> /dev/null; then
        sudo dnf install -y gcc gcc-c++ make nginx gh
    fi
elif [[ "$OSTYPE" == "darwin"* ]]; then
    # macOS
    if command -v brew &> /dev/null; then
        brew install nginx gh
        # Xcode Command Line Tools should already provide build tools
    else
        echo "Homebrew not found. Please install Homebrew first."
        exit 1
    fi
else
    echo "Unsupported OS: $OSTYPE"
    exit 1
fi

echo "Dependencies installed successfully!"

# Fix root SSH ownership and permissions
if [ -d "/root/.ssh" ]; then
    echo "Fixing /root/.ssh ownership and permissions..."
    chown -R root:root /root/.ssh
    chmod 700 /root/.ssh
    chmod 600 /root/.ssh/* 2>/dev/null || true
    chmod 644 /root/.ssh/*.pub 2>/dev/null || true
    echo "/root/.ssh ownership fixed!"
fi

# Copy SSH config from root to runner user
if [ -d "/root/.ssh" ] && [ -d "/home/runner" ]; then
    echo "Copying SSH config from /root/.ssh to /home/runner/.ssh..."
    cp -r /root/.ssh /home/runner/
    chown -R runner:runner /home/runner/.ssh
    chmod 700 /home/runner/.ssh
    chmod 600 /home/runner/.ssh/* 2>/dev/null || true
    chmod 644 /home/runner/.ssh/*.pub 2>/dev/null || true
    chmod 700 /home/runner/.ssh/gitpod 2>/dev/null || true
    chmod 600 /home/runner/.ssh/gitpod/* 2>/dev/null || true
    echo "SSH config copied with correct permissions!"
fi

# Fix SSH permissions (for mounted .ssh from Windows host)
if [ -d "$HOME/.ssh" ]; then
    echo "Fixing SSH permissions..."
    chmod 700 "$HOME/.ssh"
    chmod 600 "$HOME/.ssh"/* 2>/dev/null || true
    chmod 644 "$HOME/.ssh"/*.pub 2>/dev/null || true
    chmod 700 "$HOME/.ssh"/gitpod 2>/dev/null || true
    chmod 600 "$HOME/.ssh"/gitpod/* 2>/dev/null || true
    echo "SSH permissions fixed!"
fi

# Rebuild native Node.js modules
if [ -d "node_modules" ]; then
    echo "Rebuilding native Node.js modules..."
    npm rebuild node-pty
    echo "Native modules rebuilt successfully!"
else
    echo "node_modules not found. Run 'npm install' first."
fi 

# # Start Docker-in-Docker if requested, even in dev mode
# if [ -n "$USE_DOCKER_IN_DOCKER" ] && [ "$USE_DOCKER_IN_DOCKER" = "true" ]; then
#     if [ "$(id -u)" = "0" ]; then
#         echo "🐳 Starting Docker daemon for dev mode..."
        
#         # Start Docker daemon in background
#         dockerd --host=unix:///var/run/docker.sock \
#                 --storage-driver=vfs \
#                 --log-level=error &
        
#         DOCKERD_PID=$!
#         echo "Docker daemon started with PID: $DOCKERD_PID"
        
#         # Wait for Docker daemon to be ready
#         echo "Waiting for Docker daemon to be ready..."
#         for i in {1..30}; do
#             if docker info >/dev/null 2>&1; then
#                 echo "✅ Docker daemon is ready"
#                 break
#             fi
#             if [ $i -eq 30 ]; then
#                 echo "❌ Docker daemon failed to start within 30 seconds"
#                 exit 1
#             fi
#             sleep 1
#         done
#     else
#         echo "⚠️  Warning: Docker-in-Docker requires privileged mode and root user"
#     fi
# fi

echo "Installing kind..."
curl -Lo /usr/local/bin/kind https://kind.sigs.k8s.io/dl/latest/kind-linux-amd64 && chmod +x /usr/local/bin/kind
echo "kind installed successfully!"

echo "Installing kubectl..."
curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl"
chmod +x kubectl
mv kubectl /usr/local/bin/kubectl
echo "kubectl installed successfully!"

echo "Setting up KUBECONFIG environment variable..."
echo 'export KUBECONFIG=~/.kube/config' >> ~/.bashrc
export KUBECONFIG=~/.kube/config
echo "KUBECONFIG set to ~/.kube/config"

echo "Installing OpenShift CLI (oc)..."
curl -L https://mirror.openshift.com/pub/openshift-v4/clients/ocp/stable/openshift-client-linux.tar.gz -o oc.tar.gz
tar xvzf oc.tar.gz
chmod +x oc kubectl
mv oc /usr/local/bin/oc
rm -f oc.tar.gz README.md
echo "oc installed successfully!"

echo "Installing Helm..."
curl https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
echo "Helm installed successfully!"

echo "Installing ArgoCD CLI..."
curl -sSL -o /tmp/argocd https://github.com/argoproj/argo-cd/releases/latest/download/argocd-linux-amd64
chmod +x /tmp/argocd
mv /tmp/argocd /usr/local/bin/argocd
echo "ArgoCD CLI installed successfully!"

echo "Cleaning up installation files..."
echo "  - Removing temporary files from /tmp..."
rm -f /tmp/argocd oc.tar.gz README.md
echo "  - Temporary files removed"

if [[ "$OSTYPE" == "linux-gnu"* ]]; then
    if command -v apt-get &> /dev/null; then
        echo "  - Cleaning apt package cache..."
        sudo apt-get clean
        sudo apt-get autoclean
    elif command -v yum &> /dev/null; then
        echo "  - Cleaning yum package cache..."
        sudo yum clean all
    elif command -v dnf &> /dev/null; then
        echo "  - Cleaning dnf package cache..."
        sudo dnf clean all
    fi
fi
echo "Cleanup completed successfully!"
