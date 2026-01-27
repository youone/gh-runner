if [ "$(id -u)" = "0" ]; then
    echo "🐳 Starting Docker daemon for dev mode..."
    
    # Start Docker daemon in background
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
else
    echo "⚠️  Warning: Docker-in-Docker requires privileged mode and root user"
fi
