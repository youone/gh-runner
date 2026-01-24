# Docker-in-Docker (DinD) Support

The container now supports two Docker modes:

## Mode 1: Docker Socket Mount (Default)
Uses the host's Docker daemon by mounting `/var/run/docker.sock`.

```bash
docker-compose up
```

**Pros:**
- Simpler setup
- Faster - shares host Docker images
- Lower resource usage

**Cons:**
- Requires Docker socket access
- Containers run on host, not isolated

## Mode 2: Docker-in-Docker
Runs a separate Docker daemon inside the container.

### Setup

1. **Set environment variable:**
   ```bash
   export USE_DOCKER_IN_DOCKER=true
   ```

2. **Edit docker-compose.yml:**
   - Comment out the socket mount:
     ```yaml
     # - /var/run/docker.sock:/var/run/docker.sock
     ```
   - Optionally uncomment persistent storage:
     ```yaml
     volumes:
       - docker-data:/var/lib/docker
     # ...
     volumes:
       docker-data:
     ```

3. **Run:**
   ```bash
   docker-compose up
   ```

### Direct Docker Run

```bash
docker run -d \
  --name gh-runner \
  --privileged \
  -p 3000:3000 \
  -e USE_DOCKER_IN_DOCKER=true \
  -e GITHUB_TF_OAUTH2_CLIENT_ID=xxx \
  -e GITHUB_TF_OAUTH2_CLIENT_SECRET=xxx \
  -e SESSION_SECRET=xxx \
  -e GITHUB_INSTANCE=github.com \
  -e RUNNER_TAG=dev \
  -e BASE_URL=http://localhost:3000 \
  -v docker-data:/var/lib/docker \
  tamfrost/gh-runner:latest
```

**Pros:**
- Full isolation
- No host Docker socket needed
- Containers run inside this container

**Cons:**
- Higher resource usage
- Requires `--privileged` mode
- Slower startup (Docker daemon initialization)
- No shared image cache with host

## Requirements for DinD

- Container must run with `--privileged` flag
- Container must run as root initially (entrypoint handles user switching)
- Additional kernel capabilities may be needed in restricted environments

## Troubleshooting

**Docker daemon won't start:**
- Check logs: `docker logs gh-runner-service`
- Verify privileged mode is enabled
- Check kernel compatibility: `docker info`

**Permission errors:**
- Ensure `privileged: true` in docker-compose.yml
- Runner user is automatically added to docker group

**Slow performance:**
- DinD has overhead - consider socket mount if performance is critical
- Use persistent volume for `/var/lib/docker` to cache images
