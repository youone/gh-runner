class RunnerManager {
    constructor() {
        this.isLoading = false;
        this.defaultRepo = null;
        this.ws = null;
        this.scanData = null;
        this.terminal = null;
        this.terminalWs = null;
        this.terminalInitialized = false;
        this.init();
        this.initWebSocket();
    }

    setupConsoleLogging() {
        // Override console.log to send logs to server
        const originalLog = console.log;
        const originalError = console.error;
        const originalWarn = console.warn;
        const ws = this.ws;

        const sendLog = (level, args) => {
            if (ws && ws.readyState === WebSocket.OPEN) {
                const message = args.map(arg =>
                    typeof arg === 'object' ? JSON.stringify(arg) : String(arg)
                ).join(' ');

                ws.send(JSON.stringify({
                    type: 'client-log',
                    level: level,
                    message: message,
                    timestamp: new Date().toISOString()
                }));
            }
        };

        console.log = function (...args) {
            originalLog.apply(console, args);
            sendLog('log', args);
        };

        console.error = function (...args) {
            originalError.apply(console, args);
            sendLog('error', args);
        };

        console.warn = function (...args) {
            originalWarn.apply(console, args);
            sendLog('warn', args);
        };
    }

    initWebSocket() {
        // Build WebSocket URL using current location
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const host = window.location.host;
        const pathname = window.location.pathname.endsWith('/') 
            ? window.location.pathname 
            : window.location.pathname + '/';
        const wsUrl = `${protocol}//${host}${pathname}`;
        
        console.log('🔌 Connecting to WebSocket:', wsUrl);
        
        this.ws = new WebSocket(wsUrl);

        const connectTimeoutMs = 10000;
        const connectTimer = setTimeout(() => {
            if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
                console.warn('WebSocket connection timed out, retrying...');
                try {
                    this.ws.close();
                } catch (error) {
                    console.warn('WebSocket close failed after timeout:', error);
                }
            }
        }, connectTimeoutMs);

        const statusIndicator = document.getElementById('wsStatus');
        const logsList = document.getElementById('logsList');

        this.ws.onopen = () => {
            clearTimeout(connectTimer);
            console.log('WebSocket connected');
            statusIndicator.textContent = '● Connected';
            statusIndicator.style.color = '#2da44e';
            // Clear any existing content and show connected message
            logsList.innerHTML = '<p style="color: #2da44e;">✅ Connected to WebSocket server</p>';
            
            // Now that WebSocket is open, intercept console.log
            this.setupConsoleLogging();
        };

        this.ws.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                
                const logEntry = document.createElement('div');
                logEntry.style.marginBottom = '4px';
                
                const timestamp = new Date(data.timestamp).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                logEntry.innerHTML = `<span style="color: #888;">[${timestamp}]</span> ${data.message}`;
                
                logsList.appendChild(logEntry);
                
                // Auto-scroll to bottom
                logsList.scrollTop = logsList.scrollHeight;
                
                // Limit to last 100 messages
                while (logsList.children.length > 100) {
                    logsList.removeChild(logsList.firstChild);
                }
            } catch (error) {
                console.error('Error parsing WebSocket message:', error);
            }
        };

        this.ws.onerror = (error) => {
            clearTimeout(connectTimer);
            console.error('WebSocket error:', error);
            statusIndicator.textContent = '● Error';
            statusIndicator.style.color = '#cf222e';
        };

        this.ws.onclose = () => {
            clearTimeout(connectTimer);
            console.log('WebSocket disconnected');
            statusIndicator.textContent = '● Disconnected';
            statusIndicator.style.color = '#999';
            
            // Try to reconnect after 3 seconds
            setTimeout(() => this.initWebSocket(), 3000);
        };
    }

    async init() {
        // Set up form submission
        document.getElementById('addRunnerForm').addEventListener('submit', (e) => {
            e.preventDefault();
            this.addRunner();
        });

        // Clear repository selection error state on change
        const instanceSelect = document.getElementById('instanceSelect');
        instanceSelect.addEventListener('change', () => {
            instanceSelect.classList.remove('input-error');
        });

        // Set up refresh button
        document.getElementById('refreshButton').addEventListener('click', async () => {
            // Clear scan data and update checkboxes to empty
            this.scanData = null;
            this.updateCheckboxes();
            
            // Reload the runner list to get current status
            await this.loadRunners();
            
            // Then trigger the scan (which will update checkboxes when complete)
            this.fetchAllRunnersAcrossRepos();
        });

        // Set up clear logs button
        document.getElementById('clearLogsButton').addEventListener('click', () => {
            document.getElementById('logsList').innerHTML = '';
        });

        // Set up logout button
        document.getElementById('logoutButton').addEventListener('click', () => {
            this.logout();
        });

        // Set up event delegation for start and delete buttons
        document.getElementById('runnerList').addEventListener('click', (e) => {
            if (e.target.classList.contains('delete')) {
                const runnerName = e.target.getAttribute('data-runner-name');
                this.deleteRunner(runnerName);
            } else if (e.target.classList.contains('start')) {
                const runnerName = e.target.getAttribute('data-runner-name');
                this.startRunner(runnerName);
            }
        });

        // Set up tab switching
        document.querySelectorAll('.tab').forEach(tab => {
            tab.addEventListener('click', (e) => {
                const tabName = e.target.getAttribute('data-tab');
                this.switchTab(tabName);
            });
        });

        // Load config
        const needsAuth = await this.loadConfig();
        
        // Load build info
        this.loadBuildInfo();
        
        // Only load user info and repos if authenticated
        if (!needsAuth) {
            await this.loadUserInfo();
            await this.loadRepos();
            await this.loadRunners();
            // Trigger automatic scan after page load
            this.fetchAllRunnersAcrossRepos();
        }
    }

    async loadBuildInfo() {
        try {
            const response = await fetch('buildinfo', {
                credentials: 'include'
            });
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            
            const buildInfo = await response.json();
            const buildInfoDiv = document.getElementById('buildInfo');
            
            const commitHashStr = buildInfo.commitHash ? `Commit: <code>${buildInfo.commitHash}</code>` : '';
            const commitDateStr = buildInfo.commitDate && buildInfo.commitDate !== 'unknown' ? ` (${new Date(buildInfo.commitDate).toLocaleString('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })})` : '';
            
            let filesInfo = '';
            if (buildInfo.files) {
                filesInfo = Object.entries(buildInfo.files)
                    .map(([file, mtime]) => {
                        const date = mtime && mtime !== 'unknown' ? new Date(mtime).toLocaleString('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'unknown';
                        return `${file}: ${date}`;
                    })
                    .join(' | ');
            }
            
            buildInfoDiv.innerHTML = `
                <div>${commitHashStr}${commitDateStr}</div>
                <div style="margin-top: 5px; font-size: 11px;">${filesInfo}</div>
            `;
        } catch (error) {
            console.error('Failed to load build info:', error);
            document.getElementById('buildInfo').textContent = 'Build info unavailable';
        }
    }

    async loadConfig() {
        try {
            const response = await fetch('config', {
                credentials: 'include'
            });
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            
            const config = await response.json();
            
            // Store BASE_URL for OAuth redirects
            window.APP_BASE_URL = config.baseUrl || null;
            console.log('🔧 BASE_URL configured:', window.APP_BASE_URL);
            
            // Store GitHub instance (e.g., 'github.com' or custom enterprise instance)
            this.githubInstance = config.githubInstance || 'github.com';
            console.log('🔧 GitHub instance:', this.githubInstance);
            
            // Check if authentication is needed
            if (config.needsAuth) {
                console.warn('⚠️ Authentication required - showing login banner');
                document.getElementById('authBanner').classList.add('show');
                // Hide runner management cards
                document.getElementById('addRunnerCard').style.display = 'none';
                document.getElementById('runnersCard').style.display = 'none';
                
                // Check session status for debugging
                fetch('debug/session', { credentials: 'include' })
                    .then(r => r.json())
                    .then(session => {
                        console.log('🔍 Session debug info:', session);
                    })
                    .catch(err => console.error('Failed to get session debug info:', err));
                
                return true; // Return true to indicate auth is needed
            } else {
                console.log('✅ Already authenticated');
                document.getElementById('authBanner').classList.remove('show');
                // Show runner management cards
                document.getElementById('addRunnerCard').style.display = 'block';
                document.getElementById('runnersCard').style.display = 'block';
            }
            
            // Store default repo if provided
            this.defaultRepo = config.githubRepo || null;
            this.runnerTag = config.runnerTag || '';

            // Generate and set 16-digit hex code for runner name
            this.generateNewRunnerName();
            
            // Set default labels
            if (config.runnerLabels) {
                document.getElementById('runnerLabels').value = config.runnerLabels;
            }
            
            return false; // Return false to indicate auth is not needed
        } catch (error) {
            console.error('Error loading config:', error);
            // Continue without config - will use server defaults
            return false;
        }
    }

    generateNewRunnerName() {
        const hexCode = Array.from({length: 16}, () => Math.floor(Math.random() * 16).toString(16)).join('');
        const prefix = this.runnerTag ? `${this.runnerTag}_` : '';
        document.getElementById('runnerName').value = prefix + hexCode;
    }

    async loadUserInfo() {
        try {
            const response = await fetch('user', {
                credentials: 'include'
            });
            if (!response.ok) {
                // User not authenticated
                return;
            }
            
            const user = await response.json();
            
            console.log('👤 User data received:', user);
            console.log('🖼️ Avatar URL from GitHub:', user.avatar_url);
            console.log('🆔 User ID:', user.id);
            console.log('🔧 window.APP_BASE_URL:', window.APP_BASE_URL);
            
            // Display user info
            const avatarImg = document.getElementById('userAvatar');
            const avatarFallback = document.getElementById('userAvatarFallback');
            
            if (user.avatar_url && user.id) {
                // Use proxied avatar endpoint to bypass CORS issues
                // Build the proxy URL using the current location if BASE_URL is not set
                let proxyAvatarUrl;
                if (window.APP_BASE_URL) {
                    const baseUrl = window.APP_BASE_URL.replace(/\/$/, '');
                    proxyAvatarUrl = `${baseUrl}/avatar/${user.id}`;
                } else {
                    // Fallback to relative URL
                    const pathname = window.location.pathname.endsWith('/') 
                        ? window.location.pathname.slice(0, -1) 
                        : window.location.pathname;
                    proxyAvatarUrl = `${pathname}/avatar/${user.id}`;
                }
                
                console.log(`🖼️ Loading avatar via proxy: ${proxyAvatarUrl}`);
                
                // Try to load avatar, but don't block on failure
                avatarImg.onerror = function(event) {
                    console.error('❌ Avatar failed to load:', event);
                    console.error('❌ Failed URL:', proxyAvatarUrl);
                    this.style.display = 'none';
                    // Show fallback with initials
                    const name = user.name || user.login || 'User';
                    const initials = name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
                    avatarFallback.textContent = initials;
                    avatarFallback.style.display = 'flex';
                };
                avatarImg.onload = function() {
                    console.log('✅ Avatar loaded successfully from:', proxyAvatarUrl);
                    this.style.display = 'block';
                    avatarFallback.style.display = 'none';
                };
                avatarImg.src = proxyAvatarUrl;
            } else {
                console.warn('⚠️ No avatar URL or user ID, showing initials');
                // No avatar URL or ID, show initials
                avatarImg.style.display = 'none';
                const name = user.name || user.login || 'User';
                const initials = name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
                avatarFallback.textContent = initials;
                avatarFallback.style.display = 'flex';
            }
            
            document.getElementById('userName').textContent = user.name || user.login;
            document.getElementById('userLogin').textContent = `@${user.login}`;
            document.getElementById('userInfo').classList.remove('hidden');
        } catch (error) {
            console.error('Error loading user info:', error);
            // Silently fail - user might not be authenticated
        }
    }

    async loadRepos() {
        const instanceSelect = document.getElementById('instanceSelect');
        if (!instanceSelect) return;

        instanceSelect.innerHTML = '<option value="" disabled selected>Loading repositories...</option>';
        instanceSelect.disabled = true;

        try {
            const response = await fetch('repos', {
                credentials: 'include'
            });

            console.log('📦 Repos response status:', response.status);

            if (response.status === 401) {
                console.warn('⚠️ Not authenticated - showing auth banner');
                instanceSelect.innerHTML = '<option value="" disabled selected>Login to load repositories</option>';
                // Show auth banner if session expired
                document.getElementById('authBanner').classList.add('show');
                document.getElementById('addRunnerCard').style.display = 'none';
                document.getElementById('runnersCard').style.display = 'none';
                return;
            }

            if (!response.ok) {
                const errorText = await response.text();
                console.error(`❌ Repos request failed: ${response.status} - ${errorText}`);
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            const data = await response.json();
            const repos = data.repos || [];

            console.log(`✅ Loaded ${repos.length} repositories`);

            if (repos.length === 0) {
                instanceSelect.innerHTML = '<option value="" disabled selected>No repositories available</option>';
                return;
            }

            instanceSelect.disabled = false;
            instanceSelect.innerHTML = '<option value="" disabled selected>Select a repository</option>';

            repos.forEach(repo => {
                const option = document.createElement('option');
                option.value = repo.full_name;
                option.textContent = `${repo.full_name}${repo.private ? ' (private)' : ''}`;
                instanceSelect.appendChild(option);
            });
        } catch (error) {
            console.error('Error loading repositories:', error);
            instanceSelect.innerHTML = '<option value="" disabled selected>Failed to load repositories</option>';
        }
    }

    async logout() {
        if (!confirm('Are you sure you want to logout?')) {
            return;
        }

        try {
            const response = await fetch('auth/logout', {
                method: 'POST',
                credentials: 'include'
            });

            if (response.ok) {
                // Reload the page to show login banner
                window.location.reload();
            } else {
                throw new Error('Logout failed');
            }
        } catch (error) {
            console.error('Error logging out:', error);
            this.showMessage('Error logging out', 'error');
        }
    }

    showMessage(message, type = 'info') {
        const messageDiv = document.getElementById('message');
        messageDiv.className = type;
        messageDiv.textContent = message;
        
        // Auto-hide after 5 seconds
        setTimeout(() => {
            messageDiv.textContent = '';
            messageDiv.className = '';
        }, 5000);
    }

    setLoading(isLoading) {
        this.isLoading = isLoading;
        const container = document.querySelector('.container');
        const overlay = document.getElementById('loadingOverlay');
        
        if (isLoading) {
            // Create loading overlay if it doesn't exist
            if (!overlay) {
                const loadingOverlay = document.createElement('div');
                loadingOverlay.id = 'loadingOverlay';
                loadingOverlay.innerHTML = `
                    <div class="loading-content">
                        <div class="spinner"></div>
                        <p>Working on it...</p>
                    </div>
                `;
                document.body.appendChild(loadingOverlay);
            }
            
            container.classList.add('inactive');
            document.body.classList.add('loading');
        } else {
            container.classList.remove('inactive');
            document.body.classList.remove('loading');
        }
    }

    async loadRunners() {
        this.setLoading(true);
        try {
            const response = await fetch('runners', {
                credentials: 'include'
            });
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            
            const data = await response.json();
            this.displayRunners(data.runners);
        } catch (error) {
            console.error('Error loading runners:', error);
            this.showMessage(`Error loading runners: ${error.message}`, 'error');
            
            // Show error in runner list
            document.getElementById('runnerList').innerHTML = 
                '<p style="color: #cf222e;">Failed to load runners. Check console for details.</p>';
        } finally {
            this.setLoading(false);
        }
    }

    async fetchAllRunnersAcrossRepos() {
        try {
            console.log('Starting scan...');
            
            // Single GET request that waits for scan to complete
            const response = await fetch('api/scan', {
                credentials: 'include'
            });
            
            if (!response.ok) {
                const error = await response.json();
                console.error('Scan failed:', error);
                return;
            }
            
            const result = await response.json();
            console.log('=== SCAN COMPLETED ===');
            console.log('Scan data:', result.data);
            
            this.scanData = result.data;
            
            // Update checkboxes with scan results
            this.updateCheckboxes();
        } catch (error) {
            console.error('Error during scan:', error);
        }
    }

    updateCheckboxes() {
        console.log('Updating checkboxes with scan data');
        
        const runnerItems = document.querySelectorAll('.runner-item');
        
        runnerItems.forEach(item => {
            const deleteButton = item.querySelector('button.delete');
            const runnerName = deleteButton.getAttribute('data-runner-name');
            
            // Find checkboxes and labels in this runner item
            const checkboxes = item.querySelectorAll('.runner-presence input[type="checkbox"]');
            const labels = item.querySelectorAll('.runner-presence label');
            const [remoteCheckbox, localCheckbox] = checkboxes;
            const [remoteLabel, localLabel] = labels;
            
            if (!this.scanData) {
                // No scan data - uncheck all and remove status classes
                remoteCheckbox.checked = false;
                remoteCheckbox.className = '';
                remoteLabel.className = '';
                localCheckbox.checked = false;
                localCheckbox.className = '';
                localLabel.className = '';
                return;
            }
            
            // Check based on scan data
            const remoteRunner = this.scanData.github?.runners?.find(r => r.runner_name === runnerName);
            const isRemote = !!remoteRunner;
            const remoteOnline = remoteRunner && remoteRunner.runner_status === 'online';
            
            const localRunner = this.scanData.local?.runners?.find(r => r.name === runnerName);
            const isLocal = !!localRunner;
            const localRunning = localRunner && localRunner.isRunning;
            
            const remoteClass = isRemote ? (remoteOnline ? 'status-online' : 'status-offline') : '';
            const localClass = isLocal ? (localRunning ? 'status-online' : 'status-offline') : '';
            
            console.log(`Updating ${runnerName}: remote=${isRemote}, remoteOnline=${remoteOnline}, local=${isLocal}, localRunning=${localRunning}`);
            
            remoteCheckbox.checked = isRemote;
            remoteCheckbox.className = remoteClass;
            remoteLabel.className = remoteClass;
            
            localCheckbox.checked = isLocal;
            localCheckbox.className = localClass;
            localLabel.className = localClass;
        });
    }

    displayRunners(runners) {
        const runnerList = document.getElementById('runnerList');
        
        if (!runners || runners.length === 0) {
            runnerList.innerHTML = '<p>No runners found.</p>';
            return;
        }
        
        console.log('Displaying runners with scanData:', this.scanData);

        runnerList.innerHTML = runners.map(runner => {
            const repoName = runner.instanceName || this.defaultRepo || 'unknown';
            const githubHost = this.githubInstance || 'github.com';
            const repoLink = `https://${githubHost}/${repoName}/settings/actions/runners`;
            const runnerLink = runner.githubId ? `https://${githubHost}/${repoName}/settings/actions/runners/${runner.githubId}` : repoLink;
            const statusClass = runner.status ? `status-${runner.status}` : '';
            
            // If no scan data yet, all checkboxes are unchecked
            let isRemote = false;
            let isLocal = false;
            let remoteOnline = false;
            let localRunning = false;
            
            if (this.scanData) {
                // Check presence in different locations based on scan data
                const remoteRunner = this.scanData.github?.runners?.find(r => r.runner_name === runner.name);
                isRemote = !!remoteRunner;
                remoteOnline = remoteRunner && remoteRunner.runner_status === 'online';
                
                const localRunner = this.scanData.local?.runners?.find(r => r.name === runner.name);
                isLocal = !!localRunner;
                localRunning = localRunner && localRunner.isRunning;
            }
            
            // Determine checkbox classes based on status
            const remoteClass = isRemote ? (remoteOnline ? 'status-online' : 'status-offline') : '';
            const localClass = isLocal ? (localRunning ? 'status-online' : 'status-offline') : '';
            
            console.log(`Checking runner ${runner.name}:`, {
                name: runner.name,
                isRemote: isRemote,
                remoteOnline: remoteOnline,
                isLocal: isLocal,
                localRunning: localRunning,
                hasScanData: !!this.scanData
            });

            return `
            <div class="runner-item">
                <div class="runner-info">
                    <div>
                        <a class="runner-link" href="${repoLink}" target="_blank" rel="noopener noreferrer">${repoName}</a>
                        <a class="runner-link" href="${runnerLink}" target="_blank" rel="noopener noreferrer">${runner.name}</a>
                        <span class="runner-status ${statusClass}">${runner.status || 'unknown'}</span>
                        <a href="https://${githubHost}/${repoName}/actions" target="_blank" rel="noopener noreferrer" title="View Actions" style="margin-left: 8px; color: #0969da; text-decoration: none;">
                            <i class="fas fa-circle-play"></i>
                        </a>
                    </div>
                    <div class="runner-details">
                        Labels: ${runner.labels || 'N/A'} | 
                        Started: ${runner.startTime ? new Date(runner.startTime).toLocaleString('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'N/A'}
                        ${runner.pid ? ` | PID: ${runner.pid}` : ''}
                    </div>
                </div>
                <div class="runner-presence">
                    <label class="${remoteClass}" title="Present on GitHub">
                        <input type="checkbox" class="${remoteClass}" ${isRemote ? 'checked' : ''}>
                        Remote
                    </label>
                    <label class="${localClass}" title="Running locally">
                        <input type="checkbox" class="${localClass}" ${isLocal ? 'checked' : ''}>
                        Local
                    </label>
                </div>
                <button class="start" data-runner-name="${runner.name}" ${runner.status === 'running' ? 'disabled' : ''}>
                    Start
                </button>
                <button class="delete" data-runner-name="${runner.name}">
                    Delete
                </button>
            </div>
            `;
        }).join('');
    }

    async addRunner() {
        const name = document.getElementById('runnerName').value.trim();
        const labels = document.getElementById('runnerLabels').value.trim();
        const instanceSelect = document.getElementById('instanceSelect');
        const instanceName = instanceSelect.value.trim();

        if (!name) {
            this.showMessage('Runner name is required', 'error');
            return;
        }

        if (!instanceName) {
            instanceSelect.classList.add('input-error');
            instanceSelect.focus();
            this.showMessage('Please select a repository', 'error');
            return;
        }

        instanceSelect.classList.remove('input-error');

        this.setLoading(true);
        try {
            const response = await fetch('runners', {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    name,
                    labels: labels || undefined,
                    instanceName: instanceName || undefined
                })
            });

            const data = await response.json();

            if (response.ok) {
                this.showMessage(`Runner "${data.name}" created successfully!`, 'success');
                // Generate new random name for next runner
                this.generateNewRunnerName();
                // Clear labels field but keep instance name
                document.getElementById('runnerLabels').value = 'self-hosted,linux,docker';
                // Reload runners list
                this.loadRunners();
            } else {
                throw new Error(data.error || `HTTP error! status: ${response.status}`);
            }
        } catch (error) {
            console.error('Error adding runner:', error);
            this.showMessage(`Error adding runner: ${error.message}`, 'error');
        } finally {
            this.setLoading(false);
        }
    }

    async startRunner(name) {
        this.setLoading(true);
        try {
            const response = await fetch(`runners/${name}/start`, {
                method: 'POST',
                credentials: 'include'
            });

            const data = await response.json();

            if (response.ok) {
                this.showMessage(`Runner "${name}" started successfully!`, 'success');
                // Reload runners list
                this.loadRunners();
            } else {
                throw new Error(data.error || `HTTP error! status: ${response.status}`);
            }
        } catch (error) {
            console.error('Error starting runner:', error);
            this.showMessage(`Error starting runner: ${error.message}`, 'error');
        } finally {
            this.setLoading(false);
        }
    }

    async deleteRunner(name) {
        if (!confirm(`Are you sure you want to delete runner "${name}"?`)) {
            return;
        }

        this.setLoading(true);
        try {
            const response = await fetch(`runners/${name}`, {
                method: 'DELETE',
                credentials: 'include'
            });

            const data = await response.json();

            if (response.ok) {
                this.showMessage(`Runner "${name}" deleted successfully!`, 'success');
                // Reload runners list
                this.loadRunners();
            } else {
                throw new Error(data.error || `HTTP error! status: ${response.status}`);
            }
        } catch (error) {
            console.error('Error deleting runner:', error);
            this.showMessage(`Error deleting runner: ${error.message}`, 'error');
        } finally {
            this.setLoading(false);
        }
    }

    switchTab(tabName) {
        // Remove active class from all tabs and tab contents
        document.querySelectorAll('.tab').forEach(tab => {
            tab.classList.remove('active');
        });
        document.querySelectorAll('.tab-content').forEach(content => {
            content.classList.remove('active');
        });

        // Add active class to selected tab and content
        document.querySelector(`.tab[data-tab="${tabName}"]`).classList.add('active');
        document.getElementById(`${tabName}Tab`).classList.add('active');

        // Initialize terminal when switching to terminal tab
        if (tabName === 'terminal' && !this.terminalInitialized) {
            this.initTerminal();
            this.terminalInitialized = true;
        }
    }

    initTerminal() {
        if (!window.Terminal) {
            console.error('xterm.js not loaded');
            return;
        }

        // Create terminal instance
        this.terminal = new Terminal({
            cursorBlink: true,
            fontSize: 14,
            fontFamily: 'Consolas, "Courier New", monospace',
            theme: {
                background: '#000000',
                foreground: '#ffffff'
            }
        });

        // Load fit addon
        const fitAddon = new FitAddon.FitAddon();
        this.terminal.loadAddon(fitAddon);

        // Open terminal in container
        const terminalContainer = document.getElementById('terminal');
        this.terminal.open(terminalContainer);
        fitAddon.fit();

        // Enable copy on selection
        this.terminal.onSelectionChange(() => {
            const selection = this.terminal.getSelection();
            if (selection) {
                navigator.clipboard.writeText(selection).catch(err => {
                    console.error('Failed to copy text: ', err);
                });
            }
        });

        // Enable right-click paste
        terminalContainer.addEventListener('contextmenu', async (e) => {
            e.preventDefault();
            try {
                const text = await navigator.clipboard.readText();
                if (this.terminalWs && this.terminalWs.readyState === WebSocket.OPEN) {
                    this.terminalWs.send(JSON.stringify({
                        type: 'input',
                        data: text
                    }));
                }
            } catch (err) {
                console.error('Failed to paste text: ', err);
            }
        });

        // Connect to WebSocket for terminal
        this.connectTerminal();

        // Handle window resize
        window.addEventListener('resize', () => {
            fitAddon.fit();
        });
    }

    connectTerminal() {
        // Build WebSocket URL using current location
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const host = window.location.host;
        const pathname = window.location.pathname.endsWith('/') 
            ? window.location.pathname.slice(0, -1) 
            : window.location.pathname;
        const wsUrl = `${protocol}//${host}${pathname}/terminal`;
        
        console.log('🔌 Connecting to Terminal WebSocket:', wsUrl);
        
        this.terminalWs = new WebSocket(wsUrl);

        const connectTimeoutMs = 10000;
        const connectTimer = setTimeout(() => {
            if (this.terminalWs && this.terminalWs.readyState === WebSocket.CONNECTING) {
                console.warn('Terminal WebSocket connection timed out, retrying...');
                try {
                    this.terminalWs.close();
                } catch (error) {
                    console.warn('Terminal WebSocket close failed after timeout:', error);
                }
            }
        }, connectTimeoutMs);

        this.terminalWs.onopen = () => {
            clearTimeout(connectTimer);
            console.log('Terminal WebSocket connected');
            this.terminal.write('\r\n*** Connected to runner container terminal ***\r\n\r\n');
        };

        this.terminalWs.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === 'output') {
                    this.terminal.write(data.data);
                } else if (data.type === 'error') {
                    this.terminal.write(`\r\n\x1b[31mError: ${data.message}\x1b[0m\r\n`);
                }
            } catch (error) {
                console.error('Error parsing terminal message:', error);
            }
        };

        this.terminalWs.onerror = (error) => {
            clearTimeout(connectTimer);
            console.error('Terminal WebSocket error:', error);
            this.terminal.write('\r\n\x1b[31mWebSocket error\x1b[0m\r\n');
        };

        this.terminalWs.onclose = () => {
            clearTimeout(connectTimer);
            console.log('Terminal WebSocket disconnected');
            this.terminal.write('\r\n*** Disconnected from terminal ***\r\n');
        };

        // Send input from terminal to WebSocket
        this.terminal.onData((data) => {
            if (this.terminalWs.readyState === WebSocket.OPEN) {
                this.terminalWs.send(JSON.stringify({
                    type: 'input',
                    data: data
                }));
            }
        });
    }
}

// Global instance
let runnerManager;

// Initialize when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
    runnerManager = new RunnerManager();
});

// Make loadRunners available globally for the refresh button
function loadRunners() {
    if (runnerManager) {
        runnerManager.loadRunners();
    }
}