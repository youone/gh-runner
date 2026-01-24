#!/bin/bash

echo "Installing build tools and dependencies..."

# Detect OS
if [[ "$OSTYPE" == "linux-gnu"* ]]; then
    # Ubuntu/Debian
    if command -v apt-get &> /dev/null; then
        sudo apt-get update
        sudo apt-get install -y build-essential nginx
    # Fedora/RHEL/CentOS
    elif command -v yum &> /dev/null; then
        sudo yum install -y gcc gcc-c++ make nginx
    elif command -v dnf &> /dev/null; then
        sudo dnf install -y gcc gcc-c++ make nginx
    fi
elif [[ "$OSTYPE" == "darwin"* ]]; then
    # macOS
    if command -v brew &> /dev/null; then
        brew install nginx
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

cp -r /app/public/lib /workspace/public/lib
chown -R runner:runner /workspace/public/lib