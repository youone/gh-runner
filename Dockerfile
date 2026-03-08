# Multi-stage build for minimal image size
FROM ubuntu:22.04 AS deps

COPY certs/ /usr/local/share/ca-certificates/
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

# Install Node.js and build dependencies
RUN apt-get update && apt-get install -y \
    curl \
    python3 \
    make \
    g++ \
    ca-certificates \
    && update-ca-certificates \
    && curl -fsSL -k https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y nodejs \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Download Node.js headers and lib for offline native module compilation
RUN NODE_VERSION=$(node -v | cut -d'v' -f2) \
    && mkdir -p /usr/local/node-headers \
    && cd /usr/local/node-headers \
    && curl -k -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-headers.tar.gz" -o headers.tar.gz \
    && tar -xzf headers.tar.gz \
    && mv node-v${NODE_VERSION}/* . \
    && rm -rf node-v${NODE_VERSION} headers.tar.gz \
    && if [ "$(uname -m)" = "x86_64" ]; then \
        curl -k -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/win-x64/node.lib" -o /usr/local/node-headers/node.lib || true; \
       fi \
    && echo "Node headers installed in /usr/local/node-headers"

COPY package.json package.json
RUN npm config set strict-ssl false \
    && npm install --only=production --nodedir=/usr/local/node-headers \
    && npm cache clean --force

# Runtime stage - Ubuntu minimal with required dependencies for GitHub Actions runner
FROM ubuntu:22.04

COPY certs/*.crt /usr/local/share/ca-certificates/
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

# Install minimal requirements for GitHub Actions runner and Docker
RUN apt-get update && apt-get install -y \
    curl \
    wget \
    git \
    tar \
    jq \
    vim \
    gh \
    gzip \
    zip \
    unzip \
    sudo \
    htop \
    net-tools \
    iptables \
    iproute2 \
    libicu70 \
    liblttng-ust1 \
    libssl3 \
    apt-transport-https \
    software-properties-common \
    ca-certificates \
    && update-ca-certificates \
    && curl -fsSL -k https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y nodejs \
    && curl -fsSL -k https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /usr/share/keyrings/docker-archive-keyring.gpg \
    && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/docker-archive-keyring.gpg] https://download.docker.com/linux/ubuntu $(lsb_release -cs) stable" > /etc/apt/sources.list.d/docker.list \
    && apt-get update \
    && apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd -f docker \
    && useradd -m -s /bin/bash runner || true \
    && echo "runner ALL=(ALL) NOPASSWD:ALL" >> /etc/sudoers \
    && usermod -aG docker runner \
    && wget --no-check-certificate -qO /usr/local/bin/yq https://github.com/mikefarah/yq/releases/latest/download/yq_linux_amd64 \
    && chmod +x /usr/local/bin/yq \
    && curl -sL -k "https://github.com/starship/starship/releases/latest/download/starship-x86_64-unknown-linux-gnu.tar.gz" | tar xz -C /usr/local/bin \
    && chmod +x /usr/local/bin/starship \
    && echo 'eval "$(starship init bash)"' >> /root/.bashrc \
    && echo 'eval "$(starship init bash)"' >> /home/runner/.bashrc \
    && echo 'if [ -f ~/.bashrc ]; then . ~/.bashrc; fi' > /home/runner/.bash_profile \
    && chown runner:runner /home/runner/.bashrc /home/runner/.bash_profile

# Copy entrypoint script first (before switching context)
COPY scripts/entrypoint.sh /entrypoint.sh
COPY scripts/dev-setup.sh /usr/local/bin/dev-setup
COPY scripts/k8s-setup.sh /usr/local/bin/k8s-setup
COPY scripts/start-docker.sh /usr/local/bin/start-docker
COPY scripts/unset-proxy.sh /usr/local/bin/unset-proxy
RUN chmod +x /entrypoint.sh \
    && chmod +x /usr/local/bin/dev-setup \
    && chmod +x /usr/local/bin/k8s-setup \
    && chmod +x /usr/local/bin/start-docker \
    && chmod +x /usr/local/bin/unset-proxy \
    && sed -i 's/\r$//' /entrypoint.sh \
    && sed -i 's/\r$//' /usr/local/bin/dev-setup \
    && sed -i 's/\r$//' /usr/local/bin/k8s-setup \
    && sed -i 's/\r$//' /usr/local/bin/start-docker \
    && sed -i 's/\r$//' /usr/local/bin/unset-proxy
    
# Copy application
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /usr/local/node-headers /usr/local/node-headers
COPY server.js .
COPY githubRunner.js .
COPY githubAppAuth.js .
COPY package.json package.json
COPY public ./public
COPY fetch-all-runners-worker.js .

# Extract lib.zip if it exists
RUN if [ -f public/lib.zip ]; then \
        cp public/lib.zip /tmp/lib.zip && cd /app/public && python3 -m zipfile -e /tmp/lib.zip . && rm /tmp/lib.zip; \
    fi

# Fix Font Awesome webfonts path
RUN if [ -f /app/public/lib/all.min.css ]; then \
        sed -i 's|../webfonts/|./webfonts/|g' /app/public/lib/all.min.css; \
    fi

# Create runner user and set permissions
RUN chown -R runner:runner /app \
    && mkdir -p /actions-runner \
    && chown -R runner:runner /actions-runner \
    && mkdir -p /home/runner/runners \
    && chown -R runner:runner /home/runner/runners \
    && mkdir -p /var/lib/docker \
    && chmod 755 /var/lib/docker \
    && mkdir -p /home/runner/logs \
    && chown -R runner:runner /home/runner/logs

# Configure git safe.directory for runner user
USER runner
RUN git config --global --add safe.directory /workspace
USER root

# Ensure docker socket permissions for runner user (will be adjusted at runtime)
RUN chmod 666 /var/run/docker.sock 2>/dev/null || true

# Configure history search in .inputrc for root and runner users
RUN echo '# Enable history search with up/down arrow keys' > /root/.inputrc \
    && echo '"\e[A": history-search-backward' >> /root/.inputrc \
    && echo '"\e[B": history-search-forward' >> /root/.inputrc \
    && echo '' >> /root/.inputrc \
    && echo '# Alternative: Use Ctrl+p and Ctrl+n for history search' >> /root/.inputrc \
    && echo '"\C-p": history-search-backward' >> /root/.inputrc \
    && echo '"\C-n": history-search-forward' >> /root/.inputrc \
    && cp /root/.inputrc /home/runner/.inputrc \
    && chown runner:runner /home/runner/.inputrc

# Keep running as root so entrypoint can modify groups
# Entrypoint will switch to runner user with proper Docker permissions

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD pgrep -f "run.sh" || exit 1

EXPOSE 3000

ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "server.js"]