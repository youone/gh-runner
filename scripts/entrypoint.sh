#!/bin/bash
set -e

# Check for dev mode
if [ -n "$DEV_MODE" ]; then
    echo "🚀 Running in dev mode"
    # If no command specified, start bash
    if [ "$#" -eq 0 ] || [ "$1" = "node" ]; then
        exec /bin/bash
    else
        exec "$@"
    fi
    exit 0
fi

# Validate required environment variables
echo "Validating environment variables..."

# Check authentication method
if [ -z "$GITHUB_TOKEN" ]; then
    # If no GITHUB_TOKEN, check for OAuth credentials
    if [ -z "$GITHUB_TF_OAUTH2_CLIENT_ID" ] || [ -z "$GITHUB_TF_OAUTH2_CLIENT_SECRET" ]; then
        echo ""
        echo "ERROR: Authentication not configured properly"
        echo ""
        echo "USAGE: You must provide ONE of the following authentication methods:"
        echo ""
        echo "  Option 1 - Personal Access Token:"
        echo "    -e GITHUB_TOKEN=ghp_xxxxx"
        echo ""
        echo "  Option 2 - OAuth Application:"
        echo "    -e GITHUB_TF_OAUTH2_CLIENT_ID=xxxxx"
        echo "    -e GITHUB_TF_OAUTH2_CLIENT_SECRET=xxxxx"
        echo ""
        echo "Additionally, the following variables are REQUIRED:"
        echo "  -e GITHUB_INSTANCE=github.com (or your GitHub Enterprise URL)"
        echo "  -e RUNNER_TAG=your-runner-tag"
        echo ""
        exit 0
    fi
fi

# Check required variables
if [ -z "$GITHUB_INSTANCE" ]; then
    echo ""
    echo "ERROR: GITHUB_INSTANCE is not set"
    echo ""
    echo "USAGE: -e GITHUB_INSTANCE=github.com"
    echo "       (or your GitHub Enterprise server URL)"
    echo ""
    exit 0
fi

if [ -z "$RUNNER_TAG" ]; then
    echo ""
    echo "ERROR: RUNNER_TAG is not set"
    echo ""
    echo "USAGE: -e RUNNER_TAG=your-runner-tag"
    echo "       (used to identify this runner instance)"
    echo ""
    exit 0
fi

echo "✅ Environment validation passed"
echo "   Authentication: $([ -n "$GITHUB_TOKEN" ] && echo "Token" || echo "OAuth")"
echo "   GitHub Instance: $GITHUB_INSTANCE"
echo "   Runner Tag: $RUNNER_TAG"
echo ""

# Install certificates from /certs if they exist
if [ -d "/certs" ] && [ "$(ls -A /certs 2>/dev/null)" ]; then
    echo "Installing certificates from /certs..."
    
    # Create a combined certificate bundle for Node.js
    CERT_BUNDLE="/usr/local/share/ca-certificates/custom-bundle.crt"
    CERT_FOUND=false
    
    for cert in /certs/*.crt /certs/*.pem; do
        if [ -f "$cert" ]; then
            cert_name=$(basename "$cert")
            echo "Installing certificate: $cert_name"
            
            # Create bundle on first certificate
            if [ "$CERT_FOUND" = false ]; then
                > "$CERT_BUNDLE"
                CERT_FOUND=true
            fi
            
            cp "$cert" /usr/local/share/ca-certificates/
            # Also append to the bundle for Node.js
            cat "$cert" >> "$CERT_BUNDLE"
            echo "" >> "$CERT_BUNDLE"  # Add newline between certs
        fi
    done
    
    # Only update certificates if we found any
    if [ "$CERT_FOUND" = true ]; then
        update-ca-certificates
        
        # Set NODE_EXTRA_CA_CERTS environment variable
        export NODE_EXTRA_CA_CERTS="$CERT_BUNDLE"
        echo "NODE_EXTRA_CA_CERTS=$NODE_EXTRA_CA_CERTS"
        echo "Certificates installed successfully"
    else
        echo "No .crt or .pem certificate files found in /certs"
    fi
else
    echo "No certificates found in /certs, skipping certificate installation"
fi

# Determine Docker mode: DinD (Docker-in-Docker) or socket mount
DOCKER_MODE="none"
DOCKER_SOCKET_GID=""

if [ -n "$USE_DOCKER_IN_DOCKER" ] && [ "$USE_DOCKER_IN_DOCKER" = "true" ]; then
    DOCKER_MODE="dind"
    echo "🐳 Docker-in-Docker mode enabled"
elif [ -S /var/run/docker.sock ]; then
    DOCKER_MODE="socket"
    DOCKER_SOCKET_GID=$(stat -c '%g' /var/run/docker.sock)
    echo "🐳 Docker socket mode enabled (GID: $DOCKER_SOCKET_GID)"
else
    echo "⚠️  No Docker access configured"
fi

# Get current user info
CURRENT_USER=$(whoami)
CURRENT_UID=$(id -u)

echo "Current user: $CURRENT_USER (UID: $CURRENT_UID)"

# If we're running as root, set up Docker and switch to runner user
if [ "$CURRENT_UID" = "0" ]; then
    echo "Running as root, setting up environment..."
    
    if [ "$DOCKER_MODE" = "dind" ]; then
        echo "🚀 Starting Docker daemon in background..."
        
        # Start Docker daemon in background
        # Using vfs storage driver for better DinD compatibility
        dockerd --host=unix:///var/run/docker.sock \
                --storage-driver=vfs \
                --log-level=error &
        
        DOCKERD_PID=$!
        echo "Docker daemon started with PID: $DOCKERD_PID"
        
        # Wait for Docker daemon to be ready
        echo "Waiting for Docker daemon to be ready..."
        for i in {1..30}; do
            if docker info >/dev/null 2>&1; then
                echo "✅ Docker daemon is ready"
                break
            fi
            if [ $i -eq 30 ]; then
                echo "❌ Docker daemon failed to start within 30 seconds"
                exit 1
            fi
            sleep 1
        done
        
        # Ensure runner user can access docker
        DOCKER_GID=$(getent group docker | cut -d: -f3)
        usermod -aG docker runner
        echo "Added runner user to docker group (GID: $DOCKER_GID)"
        
    elif [ "$DOCKER_MODE" = "socket" ]; then
        echo "Setting up docker socket access for runner user..."
        
        # Create or update docker group with the socket's GID
        if ! getent group $DOCKER_SOCKET_GID > /dev/null 2>&1; then
            groupadd -g $DOCKER_SOCKET_GID docker-host
            echo "Created docker-host group with GID $DOCKER_SOCKET_GID"
        fi
        
        # Add runner to the docker group
        usermod -aG $DOCKER_SOCKET_GID runner
        echo "Added runner user to docker group"
    fi
    
    # Switch to runner user and exec the command
    echo "Switching to runner user and executing: $@"
    exec su runner -c "cd /app && exec $*"
else
    # We're already running as runner user
    if [ "$DOCKER_MODE" = "dind" ]; then
        echo "⚠️  Warning: Docker-in-Docker requires privileged mode and root user"
    fi
    echo "Already running as non-root user, executing: $@"
    exec "$@"
fi