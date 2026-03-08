require('dotenv').config({ path: __dirname + '/.env', override: true });
const { Octokit } = require('@octokit/rest');
const axios = require('axios');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { spawn, exec } = require('child_process');
const { promisify } = require('util');
const { Worker } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const pty = require('node-pty');
const https = require('https');
const session = require('express-session');
const e = require('express');
const GitHubAppAuth = require('./githubAppAuth.js');

const execAsync = promisify(exec);

// Environment variables
const GITHUB_INSTANCE = process.env.GITHUB_INSTANCE || 'github.com';
const GITHUB_REPO = process.env.GITHUB_REPO;
const DEFAULT_GITHUB_TOKEN = process.env.GITHUB_TOKEN; // Default token from environment
const RUNNER_LABELS = process.env.RUNNER_LABELS || 'self-hosted,linux,docker';
const API_PORT = process.env.API_PORT || 3000;
const RUNNER_TAG = process.env.RUNNER_TAG || '';
const GITHUB_OAUTH_CLIENT_ID = process.env.GITHUB_TF_OAUTH2_CLIENT_ID;
const GITHUB_OAUTH_CLIENT_SECRET = process.env.GITHUB_TF_OAUTH2_CLIENT_SECRET;
let BASE_URL = process.env.BASE_URL;

// Initialize GitHub App Auth
const githubAppAuth = new GitHubAppAuth();
const USE_GITHUB_APP = githubAppAuth.isConfigured();

console.log('🚀 Starting GitHub Runner Manager...');
console.log(`📋 Configuration:`);
console.log(`   BASE_URL: ${BASE_URL || 'NOT SET'}`);
console.log(`   GITHUB_INSTANCE: ${GITHUB_INSTANCE}`);
console.log(`   API_PORT: ${API_PORT}`);
if (USE_GITHUB_APP) {
  console.log(`   ✅ GitHub App authentication configured`);
  console.log(`      App ID: ${process.env.GITHUB_APP_ID}`);
  console.log(`      Client ID: ${process.env.GITHUB_APP_CLIENT_ID}`);
} else if (GITHUB_OAUTH_CLIENT_ID && GITHUB_OAUTH_CLIENT_SECRET) {
  console.log(`   ✅ OAuth App authentication configured`);
  console.log(`      Client ID: ${GITHUB_OAUTH_CLIENT_ID}`);
} else {
  console.log(`   ⚠️  No authentication configured`);
}
console.log('');

class GitHubRunner {
    constructor(options) {
        this.status = 'idle';
        this.name = options.name;
        this.owner = options.owner;
        this.repo = options.repo;
    }

    static get observedAttributes() {
        return ['status', 'runner-name', 'owner', 'repo'];
    }

    attributeChangedCallback(name, oldValue, newValue) {
        if (oldValue !== newValue) {
            switch (name) {
                case 'status':
                    this.status = newValue;
                    break;
                case 'runner-name':
                    this.name = newValue;
                    break;
                case 'owner':
                    this.owner = newValue;
                    break;
                case 'repo':
                    this.repo = newValue;
                    break;
            }
            this.render();
        }
    }
}

class GitHubRunnerManager {
  constructor() {
    // Config validation and Octokit setup moved to initialize() since they need to be async
    this.runners = new Map();
    this.runnersFile = '/home/runner/runners.json';
    this.runnersDir = '/home/runner/runners';
    this.lastScanData = null;
    this.setupAPI();
  }

  async initialize() {
    await this.validateConfig();
    this.setupOctokit(); // Setup after config validation in case OAuth2 provides the token
    await this.loadRunnerRecords();
    await this.loadExistingRunners();
  }

  async validateConfig() {
    console.log('🔍 GitHub Runner Configuration:');
    console.log(`   GITHUB_INSTANCE: ${GITHUB_INSTANCE}`);
    console.log(`   GITHUB_REPO: ${process.env.GITHUB_REPO}`);
    console.log(`   GITHUB_TOKEN: ${DEFAULT_GITHUB_TOKEN ? DEFAULT_GITHUB_TOKEN.substring(0, 10) + '...' : 'UNDEFINED'}`);
    console.log(`   RUNNER_LABELS: ${RUNNER_LABELS}`);
    console.log(`   API_PORT: ${API_PORT}`);

    // Log token source for debugging
    if (DEFAULT_GITHUB_TOKEN) {
      const tokenType = DEFAULT_GITHUB_TOKEN.startsWith('ghp_') ? 'PAT' :
        DEFAULT_GITHUB_TOKEN.startsWith('gho_') ? 'OAuth' : 'Unknown';
      console.log(`   ✅ Using ${tokenType} token from Docker environment variable`);
    } else {
      console.log(`   ℹ️  No GITHUB_TOKEN found, OAuth2 authorization available via web UI`);
      
      // Check if OAuth credentials are available
      if (GITHUB_OAUTH_CLIENT_ID && GITHUB_OAUTH_CLIENT_SECRET) {
        console.log('🔐 OAuth2 credentials configured - login via /auth/github');
        
        // Check if BASE_URL is configured (required for OAuth callback)
        if (process.env.BASE_URL) {
          BASE_URL = BASE_URL.endsWith('/') ? BASE_URL.slice(0, -1) : BASE_URL;
        }
        else {
          throw new Error('BASE_URL is required when using OAuth2 (e.g., http://192.168.1.29/github/)');
        }

        // Don't throw error, let the API start so user can login via browser
        return;
      } else {
        throw new Error('GITHUB_TOKEN or OAuth2 credentials (GITHUB_TF_OAUTH2_CLIENT_ID/SECRET) are required');
      }
    }

    // Optional legacy default repository support
    if (GITHUB_REPO) {
      const githubRepo = GITHUB_REPO;
      console.log('🔍 Raw GITHUB_REPO:', JSON.stringify(githubRepo));

      if (githubRepo && typeof githubRepo === 'string' && githubRepo.includes('/')) {
        // Legacy format: owner/repo
        this.owner = githubRepo.split('/')[0];
        this.repo = githubRepo.split('/')[1];
        console.log('🔍 Legacy format parsed:', { owner: this.owner, repo: this.repo });
      } else {
        // New format: just repository name, need to get owner from authenticated user via GitHub API
        this.repo = githubRepo;
        this.owner = null; // Will be determined later
        console.log('🔍 New format: repository name only, will determine owner from API');
      }

      // For OAuth tokens, the owner will be determined later via API call
      if (DEFAULT_GITHUB_TOKEN && DEFAULT_GITHUB_TOKEN.startsWith('gho_')) {
        console.log('🔑 OAuth token detected - will fetch owner from GitHub API');
      } else if (DEFAULT_GITHUB_TOKEN) {
        console.log('🔑 PAT token detected - using repo info from GITHUB_REPO');
      }
    } else {
      console.log('ℹ️  No default GITHUB_REPO configured; clients must supply a repository when creating runners.');
      this.owner = null;
      this.repo = null;
    }
  }



  setupOctokit() {
    // Only setup default Octokit if there's a default token
    if (!DEFAULT_GITHUB_TOKEN) {
      console.log('🔧 No default token - Octokit will be created per-session');
      return;
    }

    const baseUrl = GITHUB_INSTANCE === 'github.com' ? 'https://api.github.com' : `https://${GITHUB_INSTANCE}/api/v3`;
    console.log(`🔧 Setting up default Octokit with baseUrl: ${baseUrl}`);
    console.log(`🔧 Token type: ${DEFAULT_GITHUB_TOKEN.startsWith('ghp_') ? 'PAT' : DEFAULT_GITHUB_TOKEN.startsWith('gho_') ? 'OAuth' : 'Unknown'}`);
    console.log(`🔧 Token preview: ${DEFAULT_GITHUB_TOKEN.substring(0, 10)}...`);

    // Configure HTTPS agent to accept self-signed certificates
    const agent = new https.Agent({
      rejectUnauthorized: false  // Accept self-signed certificates
    });

    this.octokit = new Octokit({
      auth: DEFAULT_GITHUB_TOKEN,
      baseUrl,  // Changed from githubUrl to baseUrl
      request: {
        agent: agent
      }
    });

    console.log(`🔧 Default Octokit configured with SSL certificate acceptance`);
  }

  // Helper to get Octokit for a request (uses session token or default)
  getOctokitForRequest(req) {
    const sessionToken = req.session?.githubToken;
    if (sessionToken) {
      const baseUrl = GITHUB_INSTANCE === 'github.com' ? 'https://api.github.com' : `https://${GITHUB_INSTANCE}/api/v3`;
      const agent = new https.Agent({
        rejectUnauthorized: false
      });

      console.log(`🔧 Creating Octokit for session with baseUrl: ${baseUrl}`);

      return new Octokit({
        auth: sessionToken,
        baseUrl,  // Changed from githubUrl to baseUrl
        request: { agent }
      });
    }
    return this.octokit; // Fall back to default Octokit
  }

  // Helper to check if request is authenticated
  isAuthenticated(req) {
    return !!(req.session?.githubToken || DEFAULT_GITHUB_TOKEN);
  }

  // Helper to get token for request
  getTokenForRequest(req) {
    return req.session?.githubToken || DEFAULT_GITHUB_TOKEN;
  }

  // Helper to create Octokit from a specific token
  createOctokitFromToken(token) {
    const baseUrl = GITHUB_INSTANCE === 'github.com' ? 'https://api.github.com' : `https://${GITHUB_INSTANCE}/api/v3`;
    const agent = new https.Agent({
      rejectUnauthorized: false
    });

    console.log(`🔧 Creating Octokit with baseUrl: ${baseUrl}`);

    return new Octokit({
      auth: token,
      baseUrl,  // Changed from githubUrl to baseUrl
      request: { agent }
    });
  }

  async fetchAllRunnersAcrossRepos(token) {
    console.log('\n🔍 Starting worker to fetch all runners across all repositories...');
    
    const workerPath = path.join(__dirname, 'fetch-all-runners-worker.js');
    
    // Check if worker file exists
    if (!fs.existsSync(workerPath)) {
      console.log('⚠️  Worker file not found:', workerPath);
      return;
    }
    
    const worker = new Worker(workerPath, {
      workerData: {
        token: token,
        githubInstance: GITHUB_INSTANCE
      }
    });

    worker.on('message', (message) => {
      // Handle log messages from worker
      if (message.type === 'log') {
        console.log(message.message);
        return;
      }
      
      // Handle result messages
      if (message.success) {
        // Validate data structure
        if (!message.data || !message.data.github || !message.data.local) {
          console.error('❌ Invalid data structure received from worker');
          console.error('Received:', JSON.stringify(message, null, 2));
          return;
        }
        
        console.log('\n✅ Successfully fetched all runners across repositories!');
        console.log(`📊 GitHub Runners: ${message.data.github.total}`);
        console.log(`📊 Local Runners: ${message.data.local.total}`);
        
        console.log('\n📋 GitHub Runners by Repository:');
        Object.entries(message.data.github.by_repository || {}).forEach(([repo, runners]) => {
          console.log(`  ${repo}: ${runners.length} runner(s)`);
          runners.forEach(name => {
            const runner = message.data.github.runners.find(r => r.runner_name === name);
            if (runner) {
              console.log(`    - ${name} (${runner.runner_status}, ${runner.runner_busy ? 'busy' : 'idle'})`);
            }
          });
        });
        
        console.log('\n📋 Local Runners:');
        (message.data.local.runners || []).forEach(runner => {
          const status = runner.hasConfig && runner.hasCredentials ? '✅ configured' : '⚠️  unconfigured';
          console.log(`  - ${runner.name} (${status})`);
        });
        
        console.log('\n🔍 Comparison:');
        console.log(`  Matched (both GitHub & Local): ${message.data.comparison?.matched?.length || 0}`);
        if (message.data.comparison?.matched?.length > 0) {
          message.data.comparison.matched.forEach(name => console.log(`    ✅ ${name}`));
        }
        
        console.log(`  GitHub only: ${message.data.comparison?.github_only?.length || 0}`);
        if (message.data.comparison?.github_only?.length > 0) {
          message.data.comparison.github_only.forEach(r => console.log(`    🌐 ${r.name} (${r.repository})`));
        }
        
        console.log(`  Local only: ${message.data.comparison?.local_only?.length || 0}`);
        if (message.data.comparison?.local_only?.length > 0) {
          message.data.comparison.local_only.forEach(r => console.log(`    💻 ${r.name} (${r.configured ? 'configured' : 'unconfigured'})`));
        }
        
        console.log('\n📄 Runners.json File:');
        if (message.data.file) {
          console.log(`  Records in file: ${Object.keys(message.data.file).length}`);
          Object.entries(message.data.file).forEach(([name, record]) => {
            console.log(`  - ${name}:`);
            console.log(`      Directory: ${record.directory}`);
            console.log(`      Labels: ${record.labels}`);
            console.log(`      Instance: ${record.instanceName || 'N/A'}`);
            console.log(`      Started: ${record.startTime}`);
          });
        } else {
          console.log('  No runners.json file found');
        }
        
        console.log('\n📄 Full Summary:');
        console.log(JSON.stringify(message.data, null, 2));
        console.log('');
        
        // Store scan data for the GET endpoint
        this.lastScanData = message.data;
      } else {
        console.error('\n❌ Worker failed to fetch runners:');
        console.error(message.error);
      }
    });

    worker.on('error', (error) => {
      console.error('❌ Worker error:', error.message);
    });

    worker.on('exit', (code) => {
      if (code !== 0) {
        console.error(`⚠️  Worker stopped with exit code ${code}`);
      }
    });
  }

  async fetchAllRunnersAcrossReposSync(token) {
    console.log('\n🔍 Starting synchronous worker to fetch all runners...');
    
    const workerPath = path.join(__dirname, 'fetch-all-runners-worker.js');
    
    if (!fs.existsSync(workerPath)) {
      console.log('⚠️  Worker file not found:', workerPath);
      throw new Error('Worker file not found');
    }
    
    return new Promise((resolve, reject) => {
      const worker = new Worker(workerPath, {
        workerData: {
          token: token,
          githubInstance: GITHUB_INSTANCE
        }
      });

      worker.on('message', (message) => {
        if (message.type === 'log') {
          console.log(message.message);
          return;
        }
        
        if (message.success) {
          if (!message.data || !message.data.github || !message.data.local) {
            console.error('❌ Invalid data structure received from worker');
            reject(new Error('Invalid data structure'));
            return;
          }
          
          console.log('\n✅ Successfully fetched all runners!');
          console.log(`📊 Data received from worker:`);
          console.log(`   - GitHub runners: ${message.data.github.runners.length}`);
          console.log(`   - GitHub runner names: ${message.data.github.runners.map(r => r.runner_name).join(', ')}`);
          console.log(`   - Local runners: ${message.data.local.runners.length}`);
          console.log(`   - Local runner names: ${message.data.local.runners.map(r => r.name).join(', ')}`);
          console.log(`   - Matched: ${message.data.comparison.matched.length}`);
          console.log(`   - Matched names: ${message.data.comparison.matched.join(', ')}`);
          this.lastScanData = message.data;
          resolve(message.data);
        } else {
          console.error('\n❌ Worker failed:', message.error);
          reject(new Error(message.error));
        }
      });

      worker.on('error', (error) => {
        console.error('❌ Worker error:', error.message);
        reject(error);
      });

      worker.on('exit', (code) => {
        if (code !== 0) {
          console.error(`⚠️  Worker stopped with exit code ${code}`);
          reject(new Error(`Worker exited with code ${code}`));
        }
      });
    });
  }

  async determineOwner() {
    if (!this.repo) {
      throw new Error('Repository not configured; provide instanceName when calling this operation.');
    }

    if (this.owner) return this.owner;

    console.log(`🔍 Determining owner for repository: ${this.repo}`);
    try {
      const { data: user } = await this.octokit.users.getAuthenticated();
      this.owner = user.login;
      console.log(`✅ Determined owner: ${this.owner} for repository: ${this.repo}`);
      return this.owner;
    } catch (error) {
      console.error(`❌ Failed to determine owner:`, error.message);
      throw new Error('Cannot determine repository owner. Please use format owner/repo.');
    }
  }

  async testGitHubConnectivity() {
    console.log('🔍 Testing GitHub API connectivity...');
    
    const githubApiUrl = GITHUB_INSTANCE === 'github.com' 
      ? 'https://api.github.com' 
      : `https://${GITHUB_INSTANCE}/api/v3`;
    
    // Then test with our axios instance
    try {
      console.log(`🔧 Testing with configured axios instance to ${githubApiUrl}...`);
      const axiosResponse = await axiosInstance.get(githubApiUrl);
      console.log(`✅ Axios GitHub API test successful! Status: ${axiosResponse.status}`);
    } catch (error) {
      console.log(`❌ Axios GitHub API test failed: ${error.message}`);
    }
    
    // Finally test with Octokit
    try {
      console.log('🔧 Testing with Octokit...');
      const response = await this.octokit.rest.meta.get();
      console.log(`✅ GitHub API connection successful! Server: ${response.data.hooks?.join(', ') || 'GitHub'}`);
      return true;
    } catch (error) {
      console.log(`❌ GitHub API connection failed: ${error.message}`);
      return false;
    }
  }

  async getLatestRunnerVersion() {
    try {
      console.log('🔍 Fetching latest GitHub Actions runner version...');
      
      // Use github.com for runner releases (they're hosted on public GitHub)
      const runnerReleasesUrl = 'https://api.github.com/repos/actions/runner/releases/latest';
      
      // Configure axios to accept self-signed certificates
      const axiosConfig = {
        httpsAgent: new https.Agent({
          rejectUnauthorized: false  // Accept self-signed certificates
        })
      };
      
      console.log(`🔍 Fetching from: ${runnerReleasesUrl}`);
      const response = await axios.get(runnerReleasesUrl, axiosConfig);
      const latestRelease = response.data;
      const version = latestRelease.tag_name; // e.g., "v2.331.0"
      console.log(`📦 Latest runner version: ${version}`);
      return version;
    } catch (error) {
      console.error(`❌ Failed to fetch latest version: ${error.message}`);
      // Fallback to a known good version
      console.log('📦 Falling back to version v2.331.0');
      return 'v2.331.0';
    }
  }

  async getDownloadedRunnerVersion() {
    try {
      const versionFile = '/actions-runner/.version';
      if (fs.existsSync(versionFile)) {
        const version = fs.readFileSync(versionFile, 'utf8').trim();
        return version;
      }

      // Try to get version from the run.sh script
      const runShPath = '/actions-runner/run.sh';
      if (fs.existsSync(runShPath)) {
        const content = fs.readFileSync(runShPath, 'utf8');
        const match = content.match(/RUNNER_VERSION=([0-9.]+)/);
        if (match) {
          return match[1];
        }
      }
    } catch (error) {
      console.log('🔍 Could not determine downloaded runner version');
    }
    return null;
  }

  async downloadRunner() {
    console.log('📥 Downloading GitHub Actions runner...');

    const runnerDir = '/actions-runner';
    if (!fs.existsSync(runnerDir)) {
      fs.mkdirSync(runnerDir, { recursive: true });
    }

    // Get latest and current versions
    const latestVersion = await this.getLatestRunnerVersion();
    const currentVersion = await this.getDownloadedRunnerVersion();
    const latestVersionClean = latestVersion.replace('v', '');

    console.log(`📦 Latest version: ${latestVersion}, Current version: ${currentVersion || 'unknown'}`);

    // Check if we need to download
    if (fs.existsSync('/actions-runner/run.sh') && currentVersion === latestVersionClean) {
      console.log('✅ Runner already up to date');
      return;
    }

    if (currentVersion && currentVersion !== latestVersionClean) {
      console.log(`🔄 Runner needs update from ${currentVersion} to ${latestVersionClean}`);
    }

    console.log(`📥 Downloading runner ${latestVersion}...`);

    process.chdir(runnerDir);

    const versionWithoutPrefix = latestVersionClean; // Remove 'v' prefix

    const downloadUrl = `https://github.com/actions/runner/releases/download/${latestVersion}/actions-runner-linux-x64-${versionWithoutPrefix}.tar.gz`;
    console.log(`📥 Downloading from: ${downloadUrl}`);

    // Configure axios to accept self-signed certificates
    const axiosConfig = {
      method: 'GET',
      url: downloadUrl,
      responseType: 'stream',
      httpsAgent: new https.Agent({
        rejectUnauthorized: false  // Accept self-signed certificates
      })
    };

    const response = await axios(axiosConfig);

    const writer = fs.createWriteStream('actions-runner.tar.gz');
    response.data.pipe(writer);

    await new Promise((resolve, reject) => {
      writer.on('finish', resolve);
      writer.on('error', reject);
    });

    // Extract runner
    await this.execCommand('tar', ['-xzf', 'actions-runner.tar.gz']);
    await this.execCommand('rm', ['actions-runner.tar.gz']);

    console.log(`✅ Runner ${latestVersion} downloaded and extracted`);

    // Save version info for future checks
    fs.writeFileSync('/actions-runner/.version', latestVersionClean);
    console.log(`📝 Saved version ${latestVersionClean} to /actions-runner/.version`);
  }

  async getRegistrationToken(instanceNameOverride = null, token = null) {
    try {
      let owner, repo;

      // Create Octokit with provided token or default
      const octokit = token ? this.createOctokitFromToken(token) : this.octokit;
      if (!octokit) {
        throw new Error('No authentication available');
      }

      if (instanceNameOverride && instanceNameOverride.includes('/')) {
        // Use instance name as full owner/repo path
        [owner, repo] = instanceNameOverride.split('/');
        console.log(`🔍 Using instance override: ${owner}/${repo}`);
      } else {
        // Use configuration
        await this.determineOwner();
        owner = this.owner;
        repo = this.repo;
        console.log(`🔍 Using configuration: ${owner}/${repo}`);
      }

      console.log(`🔍 Requesting registration token for: ${owner}/${repo}`);

      // First test if we can access repo
      try {
        const repoResponse = await octokit.repos.get({
          owner,
          repo
        });
        console.log(`✅ Repository access confirmed for ${owner}/${repo}`);
      } catch (repoError) {
        console.log(`❌ Cannot access repository ${owner}/${repo}:`, repoError.status, repoError.message);

        if (repoError.status === 403 || repoError.message?.includes('Access denied')) {
          throw new Error(`Permission denied: GitHub token needs 'repo' scope with admin permissions for Actions.`);
        }
      }

      const response = await octokit.actions.createRegistrationTokenForRepo({
        owner,
        repo
      });

      console.log(`✅ Registration token obtained for ${owner}/${repo}`);
      return response.data.token;
    } catch (error) {
      console.log(`❌ Registration token failed:`, error.status, error.message);
      console.log(`❌ Full error:`, error);

      // Check for specific permission errors
      if (error.status === 403 || error.message?.includes('Access denied') || error.message?.includes('View permissions')) {
        throw new Error(`Permission denied: GitHub token needs 'repo' scope with admin permissions for Actions. Please check your token permissions.`);
      }

      throw new Error(`Failed to get registration token: ${error.message}`);
    }
  }

  setupWebSocket(server) {
    // Create WebSocket server attached to the Express HTTP server
    this.wss = new WebSocket.Server({ server });

    this.wss.on('connection', (ws, req) => {
      const urlPath = req.url;
      
      // Extract session ID from cookies
      let sessionId = 'unknown';
      const cookies = req.headers.cookie || '';
      const sessionMatch = cookies.match(/connect\.sid=([^;]+)/);
      if (sessionMatch && sessionMatch[1]) {
        // Extract the session ID (remove the "s:" prefix and signature if present)
        const sessionCookie = sessionMatch[1];
        sessionId = decodeURIComponent(sessionCookie.split('.')[0]); // Get the first part before signature
        if (sessionId.startsWith('s:')) {
          sessionId = sessionId.substring(2); // Remove "s:" prefix
        }
      }
      
      console.log('🔌 WebSocket connection to:', urlPath, '- Session:', sessionId);

      // Create session log directory and file
      const logsDir = `/home/runner/logs`;
      const sessionLogsDir = path.join(logsDir, sessionId);
      const clientLogFile = path.join(sessionLogsDir, 'client.log');
      
      try {
        // Create logs directory if it doesn't exist
        if (!fs.existsSync(logsDir)) {
          fs.mkdirSync(logsDir, { recursive: true });
        }
        // Create session-specific directory
        if (!fs.existsSync(sessionLogsDir)) {
          fs.mkdirSync(sessionLogsDir, { recursive: true });
        }
        console.log(`📁 Created session log directory: ${sessionLogsDir}`);
      } catch (error) {
        console.error(`❌ Failed to create log directory: ${error.message}`);
      }

      // Check if this is a terminal connection
      if (urlPath === '/terminal' || urlPath.endsWith('/terminal')) {
        this.handleTerminalConnection(ws);
        return;
      }

      // Regular log streaming connection
      console.log('🔌 WebSocket client connected for logs');
      this.wsClients.add(ws);

      ws.on('message', (message) => {
        try {
          const data = JSON.parse(message);
          
          // Handle client logs
          if (data.type === 'client-log') {
            const timestamp = new Date().toISOString();
            const logLevel = data.level || 'log';
            const logMessage = `[${timestamp}] [${logLevel.toUpperCase()}] ${data.message}\n`;
            
            // Write to client log file
            fs.appendFileSync(clientLogFile, logMessage);
            
            // Output to server stdout with [CLIENT] prefix in light blue
            const lightBlue = '\x1b[94m';
            const reset = '\x1b[0m';
            console.log(`${lightBlue}[CLIENT]${reset} ${logMessage.trim()}`);
          }
        } catch (error) {
          console.error('Error processing WebSocket message:', error.message);
        }
      });

      ws.on('close', () => {
        console.log('🔌 WebSocket client disconnected');
        this.wsClients.delete(ws);
      });

      ws.on('error', (error) => {
        console.error('❌ WebSocket error:', error.message);
        this.wsClients.delete(ws);
      });

      // Send a welcome message
      ws.send(JSON.stringify({
        type: 'connection',
        message: 'Connected to GitHub Runner Manager',
        timestamp: new Date().toISOString()
      }));
    });

    console.log('🔌 WebSocket server attached to HTTP server');

    // Override console.log to automatically broadcast to WebSocket clients
    const originalLog = console.log;
    const wsClients = this.wsClients;

    console.log = function (...args) {
      // Call the original log first
      originalLog.apply(console, args);

      // Broadcast to WebSocket clients
      const message = args.map(arg =>
        typeof arg === 'object' ? JSON.stringify(arg) : String(arg)
      ).join(' ');

      // Filter out client log lines to avoid echo back
      if (message.includes('\x1b[94m[CLIENT]\x1b[0m')) {
        return;
      }

      const payload = JSON.stringify({
        type: 'log',
        message: message,
        timestamp: new Date().toISOString()
      });

      wsClients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) {
          try {
            client.send(payload);
          } catch (error) {
            // Use originalLog here to avoid recursion
            originalLog.call(console, 'Failed to send to WebSocket client:', error.message);
          }
        }
      });
    };
  }

  health(req, res) {
    res.json({
      status: 'healthy',
      service: 'GitHub Runner Manager',
      timestamp: new Date().toISOString()
    });
  }

  getConfig(req, res) {
    console.log(`🔧 Config endpoint - BASE_URL: ${BASE_URL || 'NOT SET'}`);
    
    const isAuthenticated = this.isAuthenticated(req);
    
    res.json({
      githubRepo: GITHUB_REPO,
      githubInstance: GITHUB_INSTANCE,
      runnerLabels: RUNNER_LABELS,
      runnerTag: RUNNER_TAG,
      apiPort: API_PORT,
      baseUrl: BASE_URL || null, //BASE_URL usage
      needsAuth: !isAuthenticated,
      hasOAuthConfig: !!(GITHUB_OAUTH_CLIENT_ID && GITHUB_OAUTH_CLIENT_SECRET)
    });
  }

  getBuildInfo(req, res) {
    try {
      // Get latest git commit hash
      let commitHash = 'unknown';
      let commitDate = 'unknown';
      try {
        const { execSync } = require('child_process');
        commitHash = execSync('git rev-parse HEAD', { cwd: __dirname }).toString().trim().substring(0, 8);
        commitDate = execSync('git log -1 --format=%ai', { cwd: __dirname }).toString().trim();
      } catch (error) {
        console.warn('⚠️ Failed to get git info:', error.message);
      }

      // Get file modification times
      const getFileMtime = (filePath) => {
        try {
          const stats = fs.statSync(filePath);
          return new Date(stats.mtime).toISOString();
        } catch (error) {
          return 'unknown';
        }
      };

      const buildInfo = {
        commitHash,
        commitDate,
        files: {
          'server.js': getFileMtime(path.join(__dirname, 'server.js')),
          'index.js': getFileMtime(path.join(__dirname, 'public/index.js')),
          'index.html': getFileMtime(path.join(__dirname, 'public/index.html'))
        },
        buildTime: new Date().toISOString()
      };

      res.json(buildInfo);
    } catch (error) {
      console.error('Failed to get build info:', error.message);
      res.status(500).json({ error: 'Failed to get build info' });
    }
  }

  async getUser(req, res) {
    if (!this.isAuthenticated(req)) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const octokit = this.getOctokitForRequest(req);
      const { data: user } = await octokit.users.getAuthenticated();
      res.json(user);
    } catch (error) {
      console.error('Failed to get user info:', error.message);
      res.status(401).json({ error: 'Failed to get user info' });
    }
  }

  async getAvatar(req, res) {
    // Avatar URLs are public, but we'll use Octokit's request to handle auth if needed
    try {
      const userId = req.params.userId;
      const avatarUrl = GITHUB_INSTANCE === 'github.com'
        ? `https://avatars.githubusercontent.com/u/${userId}`
        : `https://avatars.${GITHUB_INSTANCE}/u/${userId}`;

      console.log(`🖼️ Proxying avatar from: ${avatarUrl}`);
      console.log(`🖼️ User ID: ${userId}`);
      console.log(`🖼️ GITHUB_INSTANCE: ${GITHUB_INSTANCE}`);

      // Use Octokit's request method which handles auth and SSL certificates
      const octokit = this.getOctokitForRequest(req) || this.octokit;
      
      if (!octokit) {
        // Fallback to axios if no Octokit available
        const response = await axios.get(avatarUrl, {
          responseType: 'arraybuffer',
          httpsAgent: new https.Agent({
            rejectUnauthorized: false
          }),
          timeout: 10000,
          maxRedirects: 5,
          headers: {
            'User-Agent': 'GitHub-Runner-Manager'
          }
        });
        
        const contentType = response.headers['content-type'] || 'image/png';
        res.set('Content-Type', contentType);
        res.set('Cache-Control', 'public, max-age=3600');
        res.send(response.data);
        console.log(`✅ Avatar sent to client (via axios)`);
        return;
      }

      // Use Octokit's request method
      const response = await octokit.request('GET ' + avatarUrl, {
        headers: {
          'User-Agent': 'GitHub-Runner-Manager'
        },
        request: {
          timeout: 10000
        }
      });

      console.log(`✅ Avatar response received: ${response.data.length} bytes`);

      // Determine content type (Octokit returns binary data)
      const contentType = response.headers['content-type'] || 'image/png';
      res.set('Content-Type', contentType);
      res.set('Cache-Control', 'public, max-age=3600');
      
      // Send binary data
      res.send(Buffer.from(response.data));
      
      console.log(`✅ Avatar sent to client (via Octokit)`);
    } catch (error) {
      console.error('❌ Failed to fetch avatar:', error.message);
      console.error('❌ Error stack:', error.stack);
      res.status(404).send('Avatar not found');
    }
  }

  async getRepos(req, res) {
    console.log(`📦 getRepos - Session ID: ${req.sessionID}`);
    console.log(`📦 getRepos - Has session: ${!!req.session}`);
    console.log(`📦 getRepos - Has githubToken in session: ${!!req.session?.githubToken}`);
    console.log(`📦 getRepos - isAuthenticated: ${this.isAuthenticated(req)}`);
    
    if (!this.isAuthenticated(req)) {
      console.warn(`⚠️ getRepos - Authentication required`);
      return res.status(401).json({ error: 'Authentication required' });
    }

    try {
      const octokit = this.getOctokitForRequest(req);
      console.log(`📦 getRepos - Fetching repositories...`);
      
      const repos = await octokit.paginate(octokit.repos.listForAuthenticatedUser, {
        affiliation: 'owner,collaborator,organization_member',
        visibility: 'all',
        per_page: 100,
        sort: 'pushed'
      });

      console.log(`📦 getRepos - Found ${repos.length} repositories`);

      const simplified = repos.map(repo => ({
        id: repo.id,
        name: repo.name,
        full_name: repo.full_name,
        private: repo.private,
        owner: repo.owner?.login
      }));

      res.json({ repos: simplified });
    } catch (error) {
      console.error('❌ Failed to list repositories:', error.message);
      if (error.status) {
        console.error('❌ GitHub API status:', error.status);
      }
      res.status(500).json({ error: 'Failed to list repositories', details: error.message });
    }
  }

  logout(req, res) {
    // Clear the session
    req.session.destroy((err) => {
      if (err) {
        console.error('Error destroying session:', err);
        return res.status(500).json({ error: 'Failed to logout' });
      }
      console.log('🔓 User logged out');
      res.json({ success: true, message: 'Logged out successfully' });
    });
  }

  authGitHub(req, res) {
    // Determine which authentication method to use
    const clientId = USE_GITHUB_APP ? githubAppAuth.clientId : GITHUB_OAUTH_CLIENT_ID;
    const clientSecret = USE_GITHUB_APP ? githubAppAuth.clientSecret : GITHUB_OAUTH_CLIENT_SECRET;
    const authMethod = USE_GITHUB_APP ? 'GitHub App' : 'OAuth App';
    
    if (!clientId || !clientSecret) {
      return res.status(400).send('Authentication credentials not configured');
    }

    const githubUrl = GITHUB_INSTANCE === 'github.com' ? 'https://github.com' : `https://${GITHUB_INSTANCE}`;

    // Parse BASE_URL to get the full callback URL
    let redirectUri;
    // BASE_URL includes protocol, host, and path (e.g., http://192.168.1.29/github/)
    redirectUri = `${BASE_URL}/auth/github/callback`; //BASE_URL usage

    const authUrl = `${githubUrl}/login/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=repo%20workflow`;

    console.log(`🔐 Starting ${authMethod} OAuth flow`);
    console.log(`🔐 BASE_URL: ${BASE_URL || 'NOT SET'}`);
    console.log(`🔐 Callback URI: ${redirectUri}`);
    console.log(`🔐 GitHub OAuth URL: ${authUrl}`);
    console.log(`🔐 Request URL: ${req.protocol}://${req.get('host')}${req.originalUrl}`);
    console.log(`🔐 Request Headers Host: ${req.get('host')}`);
    console.log(`🔐 Request X-Forwarded-Proto: ${req.get('x-forwarded-proto') || 'NOT SET'}`);
    console.log(`🔐 Request X-Forwarded-Host: ${req.get('x-forwarded-host') || 'NOT SET'}`);
    console.log(`🔐 Session ID before redirect: ${req.sessionID}`);
    res.redirect(authUrl);
  }

  async authGitHubCallback(req, res) {
    const { code, error } = req.query;

    // Determine home URL from BASE_URL
    console.log(`🔐 authGitHubCallback - BASE_URL from env: "${BASE_URL}"`);
    console.log(`🔐 authGitHubCallback - process.env.BASE_URL: "${process.env.BASE_URL}"`);
    console.log(`🔐 authGitHubCallback - computed homeUrl: "${BASE_URL}"`);
    console.log(`🔐 authGitHubCallback - Session ID: ${req.sessionID}`);
    console.log(`🔐 authGitHubCallback - Has session: ${!!req.session}`);

    if (error) {
      console.error(`❌ OAuth error: ${error}`);
      return res.send(`<html><body><h1>Authorization Failed</h1><p>Error: ${error}</p><p><a href="${BASE_URL}">Return to home</a></p></body></html>`); //BASE_URL usage
    }

    if (!code) {
      console.error(`❌ No authorization code received`);
      return res.send(`<html><body><h1>No Authorization Code</h1><p><a href="${BASE_URL}">Return to home</a></p></body></html>`); //BASE_URL usage
    }

    try {
      const githubUrl = GITHUB_INSTANCE === 'github.com' ? 'https://github.com' : `https://${GITHUB_INSTANCE}`;
      // Configure HTTPS agent to accept self-signed certificates
      const agent = new https.Agent({
        rejectUnauthorized: false
      });

      console.log('🔑 Exchanging authorization code for access token...');
      console.log(`🔑 GitHub URL: ${githubUrl}`);
      console.log(`🔑 Using: ${USE_GITHUB_APP ? 'GitHub App' : 'OAuth App'}`);
      
      let tokenData;
      
      if (USE_GITHUB_APP) {
        // Use GitHub App authentication
        tokenData = await githubAppAuth.exchangeCodeForToken(code);
      } else {
        // Use OAuth App authentication
        const tokenResponse = await axios.post(
          `${githubUrl}/login/oauth/access_token`,
          {
            client_id: GITHUB_OAUTH_CLIENT_ID,
            client_secret: GITHUB_OAUTH_CLIENT_SECRET,
            code: code
          },
          {
            headers: {
              'Accept': 'application/json',
              'Content-Type': 'application/json'
            },
            httpsAgent: agent
          }
        );
        
        if (tokenResponse.data.error) {
          throw new Error(`GitHub OAuth error: ${tokenResponse.data.error} - ${tokenResponse.data.error_description || 'No description'}`);
        }
        
        tokenData = tokenResponse.data;
      }

      console.log(`🔑 Token response keys: ${Object.keys(tokenData).join(', ')}`);

      if (tokenData.access_token) {
        console.log('✅ Authorization successful!');
        console.log(`✅ Token type: ${tokenData.access_token.substring(0, 4)}...`);
        
        // Store the token in session (not globally!)
        req.session.githubToken = tokenData.access_token;
        req.session.authMethod = USE_GITHUB_APP ? 'github-app' : 'oauth-app';
        
        // Force session save before redirect
        await new Promise((resolve, reject) => {
          req.session.save((err) => {
            if (err) {
              console.error('❌ Session save error:', err);
              reject(err);
            } else {
              console.log('✅ Session saved successfully');
              console.log(`✅ Session ID after save: ${req.sessionID}`);
              resolve();
            }
          });
        });
        
        console.log('✅ Token stored in user session');
        
        // Redirect to BASE_URL or home path
        console.log(`🔐 OAuth successful, redirecting to: ${BASE_URL}`);
        console.log(`🔐 BASE_URL environment variable: ${BASE_URL || 'NOT SET'}`);
        res.redirect(BASE_URL); //BASE_URL usage
      } else {
        throw new Error('No access token in response');
      }
    } catch (error) {
      console.error('❌ Token exchange failed:', error.message);
      if (error.response) {
        console.error('❌ Error response status:', error.response.status);
        console.error('❌ Error response data:', error.response.data);
      }
      console.log(`🔐 ERROR HANDLER - BASE_URL: "${BASE_URL}"`);
      console.log(`🔐 ERROR HANDLER - process.env.BASE_URL: "${process.env.BASE_URL}"`);
      console.log(`🔐 ERROR HANDLER - computed homeUrl: "${BASE_URL}"`);
      res.send(`<html><body><h1>Token Exchange Failed</h1><p>${error.message}</p><p><a href="${BASE_URL}">Return to home</a></p></body></html>`); //BASE_URL usage
    }
  }

  handleTerminalConnection(ws) {
    console.log('🖥️ Terminal WebSocket client connected');

    // Spawn bash shell with PTY for proper interactive terminal
    const shell = pty.spawn('/bin/bash', ['-i'], {
      name: 'xterm-256color',
      cols: 120,
      rows: 30,
      cwd: '/home/runner',
      env: {
        ...process.env,
        HOME: '/home/runner',
        USER: 'runner',
        SHELL: '/bin/bash',
        TERM: 'xterm-256color',
        PS1: '\\u@\\h:\\w\\$ '
      }
    });

    // Send data from shell to websocket
    shell.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'output',
          data: data
        }));
      }
    });

    shell.onExit(({ exitCode }) => {
      console.log(`🖥️ Shell exited with code ${exitCode}`);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'error',
          message: `Shell exited with code ${exitCode}`
        }));
        ws.close();
      }
    });

    // Handle input from websocket to shell
    ws.on('message', (message) => {
      try {
        const data = JSON.parse(message);
        if (data.type === 'input') {
          shell.write(data.data);
        } else if (data.type === 'resize' && data.cols && data.rows) {
          shell.resize(data.cols, data.rows);
        }
      } catch (error) {
        console.error('❌ Failed to parse terminal input:', error.message);
      }
    });

    ws.on('close', () => {
      console.log('🖥️ Terminal WebSocket client disconnected');
      shell.kill();
    });

    ws.on('error', (error) => {
      console.error('❌ Terminal WebSocket error:', error.message);
      shell.kill();
    });
  }

  setupAPI() {
    this.app = express();
    
    // Trust proxy - important for reverse proxy setups
    this.app.set('trust proxy', 1);
    
    // Parse BASE_URL to extract the path component for mounting
    let basePath = '';
    try {
      const url = new URL(BASE_URL); //BASE_URL usage
      basePath = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
      if (basePath === '/') basePath = '';
      console.log(`🔧 Mounting app at base path: "${basePath}"`);
    } catch (error) {
      console.warn(`⚠️ Could not parse BASE_URL: ${BASE_URL}, using root path`);
    }
    
    // Configure helmet to allow redirects
    this.app.use(helmet({
      contentSecurityPolicy: false
    }));
    
    this.app.use(cors({
      origin: true,
      credentials: true
    }));
    
    // Session middleware with secure configuration
    const cookiePath = basePath || '/';
    console.log(`🍪 Session cookie path: ${cookiePath}`);
    console.log(`🍪 BASE_URL: ${BASE_URL}`);
    
    // Determine if we're using HTTPS based on BASE_URL
    const isHttps = BASE_URL && BASE_URL.startsWith('https://');
    console.log(`🍪 Using HTTPS: ${isHttps}`);
    
    this.app.use(session({
      secret: process.env.SESSION_SECRET || require('crypto').randomBytes(32).toString('hex'),
      resave: false,
      saveUninitialized: false,
      proxy: true, // Trust the reverse proxy
      cookie: {
        path: cookiePath,
        secure: isHttps, // Must be true for HTTPS with sameSite: 'none'
        httpOnly: true,
        maxAge: 24 * 60 * 60 * 1000, // 24 hours
        sameSite: isHttps ? 'none' : 'lax' // Use 'none' for HTTPS, 'lax' for HTTP
      }
    }));
    
    this.app.use(express.json());

    // Initialize WebSocket clients set
    this.wsClients = new Set();

    // Create a router for all API routes
    const router = express.Router();

    // Health check endpoint
    router.get('/health', this.health.bind(this));

    // Session debug endpoint (remove in production)
    router.get('/debug/session', (req, res) => {
      res.json({
        sessionID: req.sessionID,
        hasSession: !!req.session,
        hasGithubToken: !!req.session?.githubToken,
        tokenPreview: req.session?.githubToken ? req.session.githubToken.substring(0, 10) + '...' : null,
        cookiePath: req.session?.cookie?.path,
        isAuthenticated: this.isAuthenticated(req)
      });
    });

    // Get config endpoint
    router.get('/config', this.getConfig.bind(this));

    // Get build info endpoint
    router.get('/buildinfo', this.getBuildInfo.bind(this));

    // User info endpoint
    router.get('/user', this.getUser.bind(this));

    // Avatar proxy endpoint to bypass CORS issues
    router.get('/avatar/:userId', this.getAvatar.bind(this));

    // Repository list endpoint
    router.get('/repos', this.getRepos.bind(this));

    // OAuth authentication endpoints
    router.get('/auth/github', this.authGitHub.bind(this));
    router.get('/auth/github/callback', this.authGitHubCallback.bind(this));
    router.post('/auth/logout', this.logout.bind(this));

    router.get('/api/connectivity', async (req, res) => {
      const startTime = Date.now();
      const results = {};

      console.log('🔍 Running connectivity check...');

      // Always return success with configuration info, even if GitHub is unreachable
      // This allows the connectivity checker to validate the container API is working
      const totalTime = Date.now() - startTime;

      // Test basic configuration and environment
      results.container_config = {
        status: 'success',
        response_time_ms: 1,
        github_instance: GITHUB_INSTANCE,
        github_repo: `${this.owner || 'unknown'}/${this.repo || 'unknown'}`,
        runner_labels: RUNNER_LABELS,
        api_port: API_PORT
      };

      // Test GitHub API connectivity using Octokit
      try {
        console.log('Testing GitHub API connectivity with Octokit...');
        console.log(`🔑 Using GitHub token: ${GITHUB_TOKEN ? GITHUB_TOKEN.substring(0, 10) + '...' : 'NOT SET'}`);
        console.log(`🔑 Token type: ${GITHUB_TOKEN ? (GITHUB_TOKEN.startsWith('ghp_') ? 'Personal Access Token' : GITHUB_TOKEN.startsWith('gho_') ? 'OAuth Token' : GITHUB_TOKEN.startsWith('ghs_') ? 'Installation Token' : 'Unknown') : 'None'}`);
        console.log(`🔑 Token length: ${GITHUB_TOKEN ? GITHUB_TOKEN.length : 0} characters`);

        if (this.owner && this.repo && this.owner !== 'unknown') {
          const apiStart = Date.now();
          try {
            const repoResponse = await this.octokit.repos.get({ owner: this.owner, repo: this.repo });
            const apiTime = Date.now() - apiStart;
            results.github_api = {
              status: 'success',
              response_time_ms: apiTime,
              repo_name: repoResponse.data.full_name,
              repo_id: repoResponse.data.id,
              private: repoResponse.data.private
            };
          } catch (repoError) {
            results.github_api = {
              status: 'failed',
              error: repoError.message,
              documentation_url: repoError.documentation_url,
              request: repoError.request && repoError.request.url,
              response_data: repoError.response && repoError.response.data,
              message: 'GitHub API not accessible from container (repo.get failed)'
            };
            // Stop further tests if repo is not found
            throw repoError;
          }

          // Test Actions API
          console.log('Testing GitHub Actions API with Octokit...');
          const actionsStart = Date.now();
          const runnersResponse = await this.octokit.actions.listSelfHostedRunnersForRepo({ owner: this.owner, repo: this.repo });
          const actionsTime = Date.now() - actionsStart;

          results.github_actions_api = {
            status: 'success',
            response_time_ms: actionsTime,
            runners_count: runnersResponse.data.runners.length
          };

          // Test runner registration endpoint
          console.log('Testing runner registration endpoint with Octokit...');
          const regStart = Date.now();
          const tokenResponse = await this.octokit.actions.createRegistrationTokenForRepo({ owner: this.owner, repo: this.repo });
          const regTime = Date.now() - regStart;

          results.runner_registration = {
            status: 'success',
            response_time_ms: regTime,
            token_received: !!tokenResponse.data.token,
            expires_at: tokenResponse.data.expires_at
          };

          // Test runner binary download capability
          console.log('Testing runner binary download capability...');
          const binaryStart = Date.now();
          try {
            const latestVersion = await this.getLatestRunnerVersion();
            const currentVersion = await this.getDownloadedRunnerVersion();
            const binaryTime = Date.now() - binaryStart;
            
            results.runner_binary = {
              status: 'success',
              response_time_ms: binaryTime,
              latest_version: latestVersion,
              downloaded_version: currentVersion || 'not downloaded',
              binary_path: '/actions-runner',
              up_to_date: currentVersion === latestVersion.replace('v', '')
            };
          } catch (binaryError) {
            const binaryTime = Date.now() - binaryStart;
            results.runner_binary = {
              status: 'failed',
              response_time_ms: binaryTime,
              error: binaryError.message,
              message: 'Failed to check runner binary version'
            };
          }
        } else {
          results.github_api = {
            status: 'skipped',
            message: this.owner === 'unknown' ? 'Owner/repo configuration requires GitHub API access' : 'Owner/repo not configured yet'
          };
        }
      } catch (error) {
        console.log('⚠️ GitHub connectivity test failed:', error.message);
        results.github_api = {
          status: 'failed',
          error: error.message,
          documentation_url: error.documentation_url,
          request: error.request && error.request.url,
          response_data: error.response && error.response.data,
          message: 'GitHub API not accessible from container'
        };
      }

      // Container is working if we got this far
      const finalTotalTime = Date.now() - startTime;

      res.json({
        status: 'success',
        message: 'Container API is working. GitHub API connectivity varies based on network configuration.',
        timestamp: new Date().toISOString(),
        total_test_time_ms: finalTotalTime,
        results: results,
        runner_binary_version: results.runner_binary?.downloaded_version || 'unknown',
        runner_binary_latest: results.runner_binary?.latest_version || 'unknown',
        runner_binary_up_to_date: results.runner_binary?.up_to_date || false,
        certificates_configured: !!process.env.NODE_EXTRA_CA_CERTS,
        github_instance: GITHUB_INSTANCE,
        github_repo: `${this.owner || 'unknown'}/${this.repo || 'unknown'}`,
        github_token_info: {
          token_preview: GITHUB_TOKEN ? GITHUB_TOKEN.substring(0, 10) + '...' : 'NOT SET',
          token_type: GITHUB_TOKEN ? (GITHUB_TOKEN.startsWith('ghp_') ? 'Personal Access Token' : GITHUB_TOKEN.startsWith('gho_') ? 'OAuth Token' : GITHUB_TOKEN.startsWith('ghs_') ? 'Installation Token' : 'Unknown') : 'None',
          token_length: GITHUB_TOKEN ? GITHUB_TOKEN.length : 0
        },
        network_info: {
          hostname: require('os').hostname(),
          platform: require('os').platform(),
          arch: require('os').arch(),
          node_version: process.version
        }
      });
    });

    // Get all runners (container managed) with optional GitHub IDs
    router.get('/runners', async (req, res) => {
      try {
        // Map of `${fullRepo}:${runnerName}` -> github runner id
        const githubRunnerIds = new Map();

        // Collect distinct repos from local runners
        const repos = new Set(
          Array.from(this.runners.values())
            .map(r => r.instanceName || (this.owner && this.repo ? `${this.owner}/${this.repo}` : null))
            .filter(Boolean)
        );

        // Try to fetch GitHub IDs if authenticated
        if (this.isAuthenticated(req)) {
          const octokit = this.getOctokitForRequest(req);
          for (const repoFullName of repos) {
            if (!repoFullName.includes('/')) continue;
            const [owner, repo] = repoFullName.split('/');
            try {
              const ghRunners = await octokit.actions.listSelfHostedRunnersForRepo({ owner, repo });
              ghRunners.data.runners.forEach(r => {
                const key = `${repoFullName}:${r.name}`;
                githubRunnerIds.set(key, r.id);
              });
            } catch (err) {
              console.log(`⚠️ Could not fetch GitHub runners for ${repoFullName}: ${err.message}`);
            }
          }
        }

        const runnerList = Array.from(this.runners.entries()).map(([name, runner]) => {
          const instanceName = runner.instanceName || '';
          const key = `${instanceName}:${name}`;
          return {
            name,
            status: runner.process ? 'running' : 'stopped',
            pid: runner.process?.pid || null,
            startTime: runner.startTime,
            labels: runner.labels,
            source: 'container',
            instanceName,
            githubId: githubRunnerIds.get(key) || null
          };
        });

        res.json({ runners: runnerList });
      } catch (error) {
        console.error('❌ Failed to list runners:', error.message);
        res.status(500).json({ error: 'Failed to list runners' });
      }
    });

    // Get runners from GitHub API
    router.get('/runners/github', async (req, res) => {
      try {
        console.log('🔍 Fetching runners from GitHub API...');
        const response = await this.octokit.actions.listSelfHostedRunnersForRepo({
          owner: this.owner,
          repo: this.repo
        });

        // Map local runners to their GitHub info
        const githubRunners = response.data.runners.map(runner => {
          // Find corresponding local runner info
          const localRunner = Array.from(this.runners.entries()).find(([name, r]) => name === runner.name);

          const runnerData = {
            id: runner.id,
            name: runner.name,
            status: runner.status,
            busy: runner.busy,
            labels: runner.labels.map(label => label.name).join(','),
            os: runner.os,
            architecture: runner.architecture,
            source: 'github',
            instanceName: localRunner?.[1]?.instanceName || GITHUB_REPO
          };

          return runnerData;
        });

        res.json({
          container: Array.from(this.runners.entries()).map(([name, runner]) => ({
            name,
            status: runner.process ? 'running' : 'stopped',
            pid: runner.process?.pid || null,
            startTime: runner.startTime,
            labels: runner.labels,
            source: 'container',
            instanceName: runner.instanceName || GITHUB_REPO
          })),
          github: githubRunners,
          summary: {
            containerRunners: Array.from(this.runners.keys()).length,
            githubRunners: response.data.runners.length,
            totalGithubRunners: response.data.total_count
          }
        });
      } catch (error) {
        console.error(`❌ Failed to fetch all runners: ${error.message}`);
        res.status(500).json({ error: error.message });
      }
    });

    // Get all runners (combined)
    router.get('/runners/all', async (req, res) => {
      try {
        // Get local runners
        const localRunners = Array.from(this.runners.entries()).map(([name, runner]) => ({
          name,
          status: runner.process ? 'running' : 'stopped',
          pid: runner.process?.pid || null,
          startTime: runner.startTime,
          labels: runner.labels,
          source: 'container'
        }));

        // Get GitHub runners
        const response = await this.octokit.actions.listSelfHostedRunnersForRepo({
          owner: this.owner,
          repo: this.repo
        });

        const githubRunners = response.data.runners.map(runner => ({
          id: runner.id,
          name: runner.name,
          status: runner.status,
          busy: runner.busy,
          labels: runner.labels.map(label => label.name).join(','),
          os: runner.os,
          architecture: runner.architecture,
          source: 'github'
        }));

        res.json({
          container: localRunners,
          github: githubRunners,
          summary: {
            containerRunners: localRunners.length,
            githubRunners: githubRunners.length,
            totalGithubRunners: response.data.total_count
          }
        });
      } catch (error) {
        console.error(`❌ Failed to fetch all runners: ${error.message}`);
        res.status(500).json({ error: error.message });
      }
    });

    router.post('/runners', async (req, res) => {
      try {
        console.log('📨 POST /runners called with body:', req.body);
        const { name, labels = RUNNER_LABELS, instanceName } = req.body;
        console.log(`🔍 Extracted - name: "${name}", instanceName: "${instanceName}", labels: "${labels}"`);

        // Generate 16-digit hex code for runner name if not provided
        const runnerName = name || Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');

        // Use instance name from request, fallback to configured default if available
        const finalInstanceName = instanceName || (this.owner && this.repo ? `${this.owner}/${this.repo}` : null);
        console.log(`🔍 Final instanceName: "${finalInstanceName}" (instanceName: "${instanceName}")`);

        if (!runnerName) {
          console.log('❌ No name provided in request body');
          return res.status(400).json({ error: 'Runner name is required' });
        }

        if (!finalInstanceName) {
          console.log('❌ No repository provided');
          return res.status(400).json({ error: 'Repository is required. Please select a repository.' });
        }

        if (this.runners.has(runnerName)) {
          console.log(`❌ Runner ${runnerName} already exists`);
          return res.status(409).json({ error: 'Runner with this name already exists' });
        }

        console.log(`🚀 Creating new runner: ${runnerName} with labels: ${labels}, instance: ${finalInstanceName}`);
        const token = this.getTokenForRequest(req);
        await this.createRunner(runnerName, labels, finalInstanceName, token);

        // Get the runner token from the created runner
        const createdRunner = this.runners.get(runnerName);
        const registrationToken = createdRunner?.token || null;

        res.status(201).json({
          message: 'Runner created successfully',
          name: runnerName,
          labels,
          instanceName: finalInstanceName,
          github_token: registrationToken
        });
      } catch (error) {
        console.error(`❌ Failed to fetch all runners: ${error.message}`);

        let errorMessage = error.message;
        if (error.status === 403 || error.message?.includes('Access denied') || error.message?.includes('View permissions')) {
          errorMessage = `Permission denied: GitHub token needs 'repo' scope with admin permissions for Actions.`;
        }

        res.status(500).json({ error: errorMessage });
      }
    });

    // Fetch all runners across all repositories endpoint
    router.post('/api/fetch-all-runners', (req, res) => {
      if (!this.isAuthenticated(req)) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Clear old scan data before starting new scan
      this.lastScanData = null;

      const token = this.getTokenForRequest(req);
      // Trigger the worker
      this.fetchAllRunnersAcrossRepos(token);
      
      res.json({ 
        message: 'Fetch all runners worker started. Check logs for results.',
        timestamp: new Date().toISOString()
      });
    });

    // Get scan data endpoint - triggers scan and waits for completion
    router.get('/api/scan', async (req, res) => {
      if (!this.isAuthenticated(req)) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      
      console.log('🔍 Scan requested via GET /api/scan');
      
      const token = this.getTokenForRequest(req);
      // Trigger the worker and wait for it to complete
      await this.fetchAllRunnersAcrossReposSync(token);
      
      if (!this.lastScanData) {
        return res.status(500).json({ error: 'Scan completed but no data was generated' });
      }
      
      res.json({
        data: this.lastScanData,
        timestamp: new Date().toISOString()
      });
    });

    // Status endpoint
    router.get('/status', (req, res) => {
      const runnerInfo = Array.from(this.runners.entries()).map(([name, runner]) => ({
        name,
        status: runner.process ? 'running' : 'stopped',
        pid: runner.process?.pid || null,
        startTime: runner.startTime,
        labels: runner.labels,
        instanceName: runner.instanceName || GITHUB_REPO
      }));

      res.json({
        service: 'GitHub Runner Manager',
        runners: runnerInfo,
        totalRunners: this.runners.size,
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
      });
    });

    router.post('/runners/:name/start', async (req, res) => {
      try {
        const { name } = req.params;

        if (!this.runners.has(name)) {
          return res.status(404).json({ error: 'Runner not found' });
        }

        const runner = this.runners.get(name);
        
        // Check if runner is already running
        if (runner.process && runner.process.pid) {
          try {
            // Verify process is actually running
            process.kill(runner.process.pid, 0);
            return res.status(400).json({ error: 'Runner is already running' });
          } catch (error) {
            // Process doesn't exist, we can start it
          }
        }

        console.log(`▶️  Starting runner: ${name}`);
        await this.startRunner(name);

        res.json({ message: 'Runner started successfully', name });
      } catch (error) {
        console.error(`❌ Failed to start runner: ${error.message}`);
        res.status(500).json({ error: error.message });
      }
    });

    router.delete('/runners/:name', async (req, res) => {
      try {
        const { name } = req.params;

        if (!this.runners.has(name)) {
          return res.status(404).json({ error: 'Runner not found' });
        }

        const runner = this.runners.get(name);
        const instanceName = runner?.instanceName || null;

        console.log(`🗑️ Deleting runner: ${name} from instance: ${instanceName || 'unknown'}`);
        await this.deleteRunner(name, instanceName);

        res.json({ message: 'Runner deleted successfully', name });
      } catch (error) {
        console.error(`❌ Failed to delete runner: ${error.message}`);

        let errorMessage = error.message;
        if (error.status === 403 || error.message?.includes('Access denied') || error.message?.includes('View permissions')) {
          errorMessage = `Permission denied: GitHub token needs 'repo' scope with admin permissions for Actions.`;
        }

        res.status(500).json({ error: errorMessage });
      }
    });

    // Serve static files at the base path
    this.app.use(basePath, express.static('public'));
    
    // Mount all API routes at the base path
    this.app.use(basePath, router);

    // Start the API server
    this.server = this.app.listen(API_PORT, '0.0.0.0', () => {
      console.log(`🚀 GitHub Runner Manager API running on port ${API_PORT}`);
      console.log(`🏥 Health check: ${BASE_URL}/health`);
      console.log(`📊 Runner status: ${BASE_URL}/status`);
      console.log(`📝 Runner management: ${BASE_URL}/runners`);

      // Setup WebSocket server after HTTP server is running
      this.setupWebSocket(this.server);

      console.log(`🔗 App homepage: \x1b[34m\x1b[4m${BASE_URL}\x1b[0m`);
    });
  }

  async loadRunnerRecords() {
    console.log(`📄 Loading runner records from ${this.runnersFile}`);

    try {
      if (!fs.existsSync(this.runnersFile)) {
        console.log(`📄 Runners file does not exist, starting fresh`);
        return;
      }

      const recordsData = fs.readFileSync(this.runnersFile, 'utf8');
      const records = JSON.parse(recordsData);
      console.log(`📄 Loaded ${Object.keys(records).length} runner records`);

      // Load records into memory
      for (const [name, record] of Object.entries(records)) {
        this.runners.set(name, {
          process: null, // Will be set in loadExistingRunners
          directory: record.directory,
          labels: record.labels,
          startTime: record.startTime,
          token: record.token,
          instanceName: record.instanceName,
          // runner: new GitHubRunner(this, name, record.directory, record.labels, record.instanceName)
        });
      }
    } catch (error) {
      console.error(`❌ Failed to load runner records: ${error.message}`);
    }
  }

  async saveRunnerRecords() {
    console.log(`💾 Saving runner records to ${this.runnersFile}`);

    try {
      const records = {};

      for (const [name, runner] of this.runners.entries()) {
        records[name] = {
          directory: runner.directory,
          labels: runner.labels,
          startTime: runner.startTime,
          token: runner.token,
          instanceName: runner.instanceName
        };
      }

      // Ensure directory exists before writing
      const fileDir = path.dirname(this.runnersFile);
      if (!fs.existsSync(fileDir)) {
        fs.mkdirSync(fileDir, { recursive: true });
      }

      fs.writeFileSync(this.runnersFile, JSON.stringify(records, null, 2));

      // Try to align ownership with the runners directory to avoid future permission issues
      try {
        const dirStat = fs.statSync(this.runnersDir);
        fs.chownSync(this.runnersFile, dirStat.uid, dirStat.gid);
      } catch (err) {
        console.log(`⚠️ Could not adjust ownership on ${this.runnersFile}: ${err.message}`);
      }

      console.log(`💾 Saved ${Object.keys(records).length} runner records`);
    } catch (error) {
      console.error(`❌ Failed to save runner records: ${error.message}`);
    }
  }

  async loadExistingRunners() {
    const runnersDir = '/home/runner/runners';
    console.log(`🔍 Scanning for existing runners in ${runnersDir}`);

    try {
      console.log(`📁 Checking if directory exists: ${runnersDir}`);
      console.log(`📁 Directory exists: ${fs.existsSync(runnersDir)}`);

      if (!fs.existsSync(runnersDir)) {
        console.log(`📁 Runners directory ${runnersDir} does not exist`);
        return;
      }

      const runnerDirs = fs.readdirSync(runnersDir);
      console.log(`📁 Found ${runnerDirs.length} directories:`, runnerDirs);

      for (const runnerName of runnerDirs) {
        const runnerPath = path.join(runnersDir, runnerName);
        const stat = fs.statSync(runnerPath);

        if (stat.isDirectory()) {
          console.log(`🏃 Loading runner: ${runnerName}`);

          // Get existing record if available
          const existingRecord = this.runners.get(runnerName) || {};

          // Check if runner is actually running by looking for run.sh process
          let isRunning = false;
          let runnerProcess = null;

          try {
            // Check if there's a run.sh process for this runner
            const { stdout } = await execAsync(`pgrep -f "run.sh" | head -5`);
            const pids = stdout.trim().split('\n').filter(pid => pid);

            if (pids.length > 0) {
              // Check if any of these processes are running from our runner directory
              for (const pid of pids) {
                try {
                  const { stdout: cwd } = await execAsync(`readlink /proc/${pid}/cwd`);
                  if (cwd.trim() === runnerPath) {
                    console.log(`✅ Found running runner ${runnerName} with PID ${pid}`);
                    isRunning = true;

                    // Create a mock process object
                    runnerProcess = {
                      pid: parseInt(pid),
                      kill: (signal) => {
                        try {
                          process.kill(parseInt(pid), signal);
                        } catch (error) {
                          console.log(`⚠️ Could not kill process ${pid}: ${error.message}`);
                        }
                      }
                    };
                    break;
                  }
                } catch (error) {
                  // Process might have died, continue checking
                  continue;
                }
              }
            }
          } catch (error) {
            console.log(`🔍 Could not check running processes for ${runnerName}: ${error.message}`);
          }

          // Update runner record with current state
          const updatedRunner = {
            ...existingRecord,
            process: runnerProcess,
            directory: existingRecord.directory || runnerPath,
            labels: existingRecord.labels || RUNNER_LABELS,
            startTime: existingRecord.startTime || stat.ctime.toISOString(),
            token: existingRecord.token || null,
            instanceName: existingRecord.instanceName || GITHUB_REPO
          };

          this.runners.set(runnerName, updatedRunner);

          const status = isRunning ? 'running' : 'stopped';
          console.log(`✅ Loaded runner: ${runnerName} (status: ${status})`);
        }
      }

      console.log(`📊 Total runners loaded: ${this.runners.size}`);
      // Save updated records
      await this.saveRunnerRecords();
    } catch (error) {
      console.error(`❌ Failed to load existing runners: ${error.message}`);
    }
  }

  async execCommand(command, args = []) {
    return new Promise((resolve, reject) => {
      const process = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });

      process.stdout.on('data', (data) => {
        console.log(`[STDOUT] ${data.toString().trim()}`);
      });

      process.stderr.on('data', (data) => {
        console.log(`[STDERR] ${data.toString().trim()}`);
      });

      process.on('close', (code) => {
        if (code === 0) {
          resolve({ stdout: '', stderr: '' });
        } else {
          reject(new Error(`Command failed with exit code ${code}`));
        }
      });

      process.on('error', (error) => {
        reject(error);
      });
    });
  }

  async createRunner(name, labels, instanceName = null, token = null) {
    try {
      console.log(`🚀 createRunner called - name: "${name}", labels: "${labels}", instanceName: "${instanceName}"`);
      const runnerToken = await this.getRegistrationToken(instanceName, token);
      console.log(`🔑 Got registration token for runner: ${name}`);

      const runnerDir = `/home/runner/runners/${name}`;

      // Ensure the runners directory exists
      await this.execCommand('mkdir', ['-p', '/home/runner/runners']);

      // Copy runner files to unique directory
      await this.execCommand('cp', ['-r', '/actions-runner/.', runnerDir]);

      // Change ownership to runner user so they can write to the directory
      await this.execCommand('chown', ['-R', 'runner:runner', runnerDir]);
      console.log(`📝 Changed ownership of ${runnerDir} to runner user`);

      const serverUrl = `https://${GITHUB_INSTANCE}`;

      // Use instance name if provided, otherwise use configuration
      let repoPath;
      if (instanceName && instanceName.includes('/')) {
        // Instance name is full owner/repo path
        repoPath = instanceName;
        console.log(`🔍 Using instance name as full repository path: ${repoPath}`);
      } else if (this.owner && this.repo) {
        // Use configuration owner/repo when provided
        repoPath = `${this.owner}/${this.repo}`;
        console.log(`🔍 Using configuration repository path: ${repoPath}`);
      } else {
        throw new Error('Repository not provided. Please select a repository.');
      }

      const finalInstanceName = repoPath;

      console.log(`[runner-log-message]Creating runner for repository: ${instanceName}`);
      console.log(`🔍 Creating runner for repository: ${instanceName}`);
      console.log(`🔍 Final repository path: ${repoPath}`);

      const configArgs = [
        './config.sh',
        '--url', `${serverUrl}/${repoPath}`,
        '--token', runnerToken,
        '--name', name,
        '--labels', labels,
        '--unattended',
        '--replace'
      ];

      // Change to runner directory before configuration
      const originalCwd = process.cwd();
      process.chdir(runnerDir);

      try {
        await this.execCommand('bash', configArgs);
        console.log(`[runner-log-message]Runner configured: ${name}`);
        console.log(`⚙️ Runner configured: ${name}`);

        // Start runner process in detached mode with disown to survive parent exit
        const runnerProcess = spawn('bash', ['-c', 'setsid ./run.sh </dev/null >/dev/null 2>&1 & echo $!'], {
          stdio: ['ignore', 'pipe', 'ignore'],
          cwd: runnerDir,
          detached: true,
          shell: false
        });

        // Unref the process so it doesn't prevent parent from exiting
        runnerProcess.unref();

        // Capture the PID from the output
        let pidOutput = '';
        runnerProcess.stdout.on('data', (data) => {
          pidOutput += data.toString();
        });

        // Wait briefly to capture PID
        await new Promise(resolve => setTimeout(resolve, 100));

        const runner = {
          process: runnerProcess,
          directory: runnerDir,
          labels,
          startTime: new Date().toISOString(),
          token: runnerToken,
          instanceName: instanceName
        };

        runnerProcess.on('close', (code) => {
          console.log(`⚠️ Runner ${name} process exited with code ${code}`);
          if (this.runners.has(name)) {
            this.runners.delete(name);
          }
        });

        runnerProcess.on('error', (error) => {
          console.error(`❌ Runner ${name} process error: ${error.message}`);
          if (this.runners.has(name)) {
            this.runners.delete(name);
          }
        });

        this.runners.set(name, runner);
        console.log(`✅ Runner started: ${name}`);

        // Wait a moment for the runner to initialize
        await new Promise(resolve => setTimeout(resolve, 2000));

        // Save runner record with token
        await this.saveRunnerRecords();

      } finally {
        // Restore original working directory
        process.chdir(originalCwd);
      }

    } catch (error) {
      console.error(`❌ Failed to create runner ${name}: ${error.message}`);
      throw error;
    }
  }

  async startRunner(name) {
    const runner = this.runners.get(name);
    
    if (!runner) {
      throw new Error('Runner not found');
    }

    if (!runner.directory || !fs.existsSync(runner.directory)) {
      throw new Error('Runner directory not found');
    }

    const runShPath = path.join(runner.directory, 'run.sh');
    if (!fs.existsSync(runShPath)) {
      throw new Error('run.sh not found in runner directory');
    }

    console.log(`▶️  Starting runner ${name} from ${runner.directory}`);

    // Start runner process in detached mode with disown to survive parent exit
    const runnerProcess = spawn('bash', ['-c', 'setsid ./run.sh </dev/null >/dev/null 2>&1 & echo $!'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      cwd: runner.directory,
      detached: true,
      shell: false
    });

    // Unref the process so it doesn't prevent parent from exiting
    runnerProcess.unref();

    // Capture the PID from the output
    let pidOutput = '';
    runnerProcess.stdout.on('data', (data) => {
      pidOutput += data.toString();
    });

    // Wait briefly to capture PID
    await new Promise(resolve => setTimeout(resolve, 100));

    // Update runner with new process
    runner.process = runnerProcess;
    runner.startTime = new Date().toISOString();

    runnerProcess.on('close', (code) => {
      console.log(`⚠️ Runner ${name} process exited with code ${code}`);
      if (this.runners.has(name)) {
        const runner = this.runners.get(name);
        runner.process = null;
      }
    });

    runnerProcess.on('error', (error) => {
      console.error(`❌ Runner ${name} process error: ${error.message}`);
      if (this.runners.has(name)) {
        const runner = this.runners.get(name);
        runner.process = null;
      }
    });

    console.log(`✅ Runner ${name} started with PID ${runnerProcess.pid}`);

    // Save updated records
    await this.saveRunnerRecords();
  }

  async deleteRunner(name, instanceName = null) {
    const runner = this.runners.get(name);
    const finalInstanceName = instanceName || runner?.instanceName || null;

    console.log(`🗑️ deleteRunner called - name: "${name}", instanceName: "${instanceName}", finalInstanceName: "${finalInstanceName}"`);

    if (runner && runner.process) {
      runner.process.kill('SIGTERM');
    }

    try {
      // First try to unregister from GitHub API (only if we know the repo)
      if (finalInstanceName) {
        try {
          await this.unregisterRunnerFromGitHub(name, finalInstanceName);
        } catch (error) {
          console.log(`⚠️ Could not unregister from GitHub API: ${error.message}`);
        }
      }

      // Then try local config script (for runners with tokens)
      if (runner && runner.directory) {
        const originalCwd = process.cwd();
        process.chdir(runner.directory);
        try {
          if (runner.token) {
            await this.execCommand('bash', ['./config.sh', 'remove', '--token', runner.token]);
            console.log(`🗑️ Runner unregistered via config script: ${name}`);
          }
        } catch (error) {
          console.error(`⚠️ Failed to unregister runner locally ${name}: ${error.message}`);
        }
        process.chdir(originalCwd);
      }

      // Remove runner directory
      if (runner && runner.directory) {
        await this.execCommand('rm', ['-rf', runner.directory]);
      }

      this.runners.delete(name);
      console.log(`✅ Runner deleted: ${name}`);

      // Save updated records after deletion
      await this.saveRunnerRecords();
    } catch (error) {
      console.error(`❌ Failed to delete runner ${name}: ${error.message}`);
    }
  }

  async unregisterRunnerFromGitHub(runnerName, instanceNameOverride = null) {
    try {
      let owner, repo;

      if (instanceNameOverride && instanceNameOverride.includes('/')) {
        [owner, repo] = instanceNameOverride.split('/');
      } else {
        await this.determineOwner();
        owner = this.owner;
        repo = this.repo;
      }

      console.log(`🔍 Looking for runner "${runnerName}" in ${owner}/${repo}`);

      // Get all runners for the repository
      const response = await this.octokit.actions.listSelfHostedRunnersForRepo({
        owner,
        repo
      });

      // Find the runner by name
      const runnerToDelete = response.data.runners.find(runner => runner.name === runnerName);

      if (!runnerToDelete) {
        console.log(`⚠️ Runner "${runnerName}" not found in GitHub API`);
        return;
      }

      console.log(`🗑️ Deleting runner "${runnerName}" (ID: ${runnerToDelete.id}) from GitHub`);

      // Delete the runner from GitHub
      await this.octokit.actions.deleteSelfHostedRunnerFromRepo({
        owner,
        repo,
        runner_id: runnerToDelete.id
      });

      console.log(`✅ Runner "${runnerName}" deleted from GitHub`);
    } catch (error) {
      console.error(`❌ Failed to delete runner from GitHub: ${error.message}`);

      if (error.status === 403 || error.message?.includes('Access denied') || error.message?.includes('View permissions')) {
        throw new Error(`Permission denied: GitHub token needs 'repo' scope with admin permissions for Actions.`);
      }

      throw error;
    }
  }

  async restartRunner(name, labels = RUNNER_LABELS) {
    if (!this.runners.has(name)) {
      throw new Error(`Runner ${name} not found`);
    }

    await this.deleteRunner(name);
    await this.createRunner(name, labels);
    console.log(`🔄 Runner ${name} restarted`);
  }
}

// Start the runner manager
async function startRunnerManager() {
  const runnerManager = new GitHubRunnerManager();

  // Initialize (validate config, load runners) before downloading
  await runnerManager.initialize();
  
  // Download the GitHub Actions runner
  await runnerManager.downloadRunner();
}

startRunnerManager().catch(console.error);