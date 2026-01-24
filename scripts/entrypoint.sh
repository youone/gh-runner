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

# Get the group ID of the Docker socket (if it exists)
if [ -S /var/run/docker.sock ]; then
    DOCKER_SOCKET_GID=$(stat -c '%g' /var/run/docker.sock)
else
    echo "Docker socket not found, skipping Docker group setup"
    DOCKER_SOCKET_GID=""
fi

# Get current user info
CURRENT_USER=$(whoami)
CURRENT_UID=$(id -u)

echo "Current user: $CURRENT_USER (UID: $CURRENT_UID)"
echo "Docker socket GID: $DOCKER_SOCKET_GID"

# If we're running as root, switch to runner user with docker access
if [ "$CURRENT_UID" = "0" ]; then
    echo "Running as root, setting up docker access for runner user..."
    
    # Create or update docker group with the socket's GID (if socket exists)
    if [ -n "$DOCKER_SOCKET_GID" ]; then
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
    # We're already running as runner user, just exec
    echo "Already running as non-root user, executing: $@"
    exec "$@"
fi