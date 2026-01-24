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

# Rebuild native Node.js modules
if [ -d "node_modules" ]; then
    echo "Rebuilding native Node.js modules..."
    npm rebuild node-pty
    echo "Native modules rebuilt successfully!"
else
    echo "node_modules not found. Run 'npm install' first."
fi 
