/**
 * GitHub App Authentication Module
 * 
 * Handles authentication for GitHub Apps including:
 * - JWT generation for app authentication
 * - Installation token management
 * - User-to-server OAuth flow
 */

const jwt = require('jsonwebtoken');
const axios = require('axios');
const https = require('https');
const fs = require('fs');

class GitHubAppAuth {
  constructor(options = {}) {
    this.appId = options.appId || process.env.GITHUB_APP_ID;
    this.clientId = options.clientId || process.env.GITHUB_APP_CLIENT_ID;
    this.clientSecret = options.clientSecret || process.env.GITHUB_APP_CLIENT_SECRET;
    this.privateKeyPath = options.privateKeyPath || process.env.GITHUB_APP_PRIVATE_KEY_PATH;
    this.installationId = options.installationId || process.env.GITHUB_APP_INSTALLATION_ID;
    this.githubInstance = options.githubInstance || process.env.GITHUB_INSTANCE || 'github.com';
    
    this.privateKey = null;
    this.installationToken = null;
    this.tokenExpiresAt = null;
    
    // Load private key if path is provided
    if (this.privateKeyPath && fs.existsSync(this.privateKeyPath)) {
      this.privateKey = fs.readFileSync(this.privateKeyPath, 'utf8');
      console.log('✅ GitHub App private key loaded');
    } else if (process.env.GITHUB_APP_PRIVATE_KEY) {
      // Support base64 encoded private key in env var
      this.privateKey = Buffer.from(process.env.GITHUB_APP_PRIVATE_KEY, 'base64').toString('utf8');
      console.log('✅ GitHub App private key loaded from environment');
    }
    
    // Configure HTTPS agent for self-signed certificates
    this.httpsAgent = new https.Agent({
      rejectUnauthorized: false
    });
  }
  
  /**
   * Check if GitHub App is configured
   */
  isConfigured() {
    return !!(this.appId && this.privateKey && this.clientId && this.clientSecret);
  }
  
  /**
   * Get base GitHub URL
   */
  getGitHubUrl() {
    return this.githubInstance === 'github.com' 
      ? 'https://github.com' 
      : `https://${this.githubInstance}`;
  }
  
  /**
   * Get API base URL
   */
  getApiUrl() {
    return this.githubInstance === 'github.com'
      ? 'https://api.github.com'
      : `https://${this.githubInstance}/api/v3`;
  }
  
  /**
   * Generate JWT for GitHub App authentication
   * Valid for 10 minutes
   */
  generateJWT() {
    if (!this.appId || !this.privateKey) {
      throw new Error('GitHub App ID and private key are required');
    }
    
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iat: now - 60, // issued at (1 minute ago to account for clock drift)
      exp: now + (10 * 60), // expires in 10 minutes
      iss: this.appId
    };
    
    return jwt.sign(payload, this.privateKey, { algorithm: 'RS256' });
  }
  
  /**
   * Get installation token
   * Cached and auto-refreshed when expired
   */
  async getInstallationToken(installationId = null) {
    const targetInstallationId = installationId || this.installationId;
    
    if (!targetInstallationId) {
      throw new Error('Installation ID is required');
    }
    
    // Return cached token if still valid
    if (this.installationToken && this.tokenExpiresAt) {
      const now = new Date();
      const expiresIn = Math.floor((this.tokenExpiresAt - now) / 1000);
      if (expiresIn > 60) { // If more than 1 minute until expiration
        console.log(`🔑 Using cached installation token (expires in ${expiresIn}s)`);
        return this.installationToken;
      }
    }
    
    // Generate new installation token
    const jwtToken = this.generateJWT();
    const apiUrl = this.getApiUrl();
    
    console.log(`🔑 Requesting new installation token for installation ${targetInstallationId}`);
    
    try {
      const response = await axios.post(
        `${apiUrl}/app/installations/${targetInstallationId}/access_tokens`,
        {},
        {
          headers: {
            'Authorization': `Bearer ${jwtToken}`,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
          },
          httpsAgent: this.httpsAgent
        }
      );
      
      this.installationToken = response.data.token;
      this.tokenExpiresAt = new Date(response.data.expires_at);
      
      console.log(`✅ Installation token obtained (expires: ${this.tokenExpiresAt.toISOString()})`);
      return this.installationToken;
    } catch (error) {
      console.error('❌ Failed to get installation token:', error.response?.data || error.message);
      throw error;
    }
  }
  
  /**
   * Get all installations for the app
   */
  async getInstallations() {
    const jwtToken = this.generateJWT();
    const apiUrl = this.getApiUrl();
    
    try {
      const response = await axios.get(`${apiUrl}/app/installations`, {
        headers: {
          'Authorization': `Bearer ${jwtToken}`,
          'Accept': 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28'
        },
        httpsAgent: this.httpsAgent
      });
      
      return response.data;
    } catch (error) {
      console.error('❌ Failed to get installations:', error.response?.data || error.message);
      throw error;
    }
  }
  
  /**
   * Get OAuth authorization URL for user authentication
   */
  getAuthorizationUrl(redirectUri, state = '') {
    const githubUrl = this.getGitHubUrl();
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      state: state
    });
    
    return `${githubUrl}/login/oauth/authorize?${params.toString()}`;
  }
  
  /**
   * Exchange OAuth code for user access token
   */
  async exchangeCodeForToken(code) {
    const githubUrl = this.getGitHubUrl();
    
    try {
      const response = await axios.post(
        `${githubUrl}/login/oauth/access_token`,
        {
          client_id: this.clientId,
          client_secret: this.clientSecret,
          code: code
        },
        {
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json'
          },
          httpsAgent: this.httpsAgent
        }
      );
      
      if (response.data.error) {
        throw new Error(`${response.data.error}: ${response.data.error_description || 'No description'}`);
      }
      
      return response.data;
    } catch (error) {
      console.error('❌ Failed to exchange code for token:', error.response?.data || error.message);
      throw error;
    }
  }
  
  /**
   * Create an Octokit instance with installation token
   */
  async createOctokitInstance(Octokit, installationId = null) {
    const token = await this.getInstallationToken(installationId);
    const baseUrl = this.getApiUrl();
    
    return new Octokit({
      auth: token,
      baseUrl: baseUrl,
      request: {
        agent: this.httpsAgent
      }
    });
  }
}

module.exports = GitHubAppAuth;
