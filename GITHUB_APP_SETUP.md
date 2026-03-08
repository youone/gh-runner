# GitHub App Setup Guide

## Why GitHub App vs OAuth App?

**GitHub App Benefits:**
- More granular permissions (repository, organization, or account-level)
- Higher rate limits (5,000 requests/hour per installation)
- Can act as itself or on behalf of a user
- Better security with short-lived installation tokens
- Webhook support built-in

**OAuth App:**
- Acts only as the user
- Lower rate limits (5,000 requests/hour per user)
- Long-lived tokens
- Simpler setup for user authentication

## Steps to Create GitHub App

### 1. Create the GitHub App

Go to: https://github.com/settings/apps/new

**Configuration:**
- **GitHub App name**: `GitHub Runner Manager` (or your preferred name)
- **Homepage URL**: `http://localhost:3000/ghrunners`
- **Callback URL**: `http://localhost:3000/ghrunners/auth/github/callback`
- **Webhook**: 
  - Active: ✓ (optional)
  - Webhook URL: `http://localhost:3000/ghrunners/webhook`
  - Webhook secret: (generate a random string)

**Permissions:**
- Repository permissions:
  - **Actions**: Read & Write (to manage self-hosted runners)
  - **Administration**: Read & Write (to register runners)
  - **Metadata**: Read-only (auto-selected)

**Where can this GitHub App be installed?**
- Select: "Only on this account" (or "Any account" if you want to share)

### 2. After Creation

1. **Note the App ID** (shown on the app settings page)
2. **Generate a private key** (scroll down, click "Generate a private key")
   - This downloads a `.pem` file
3. **Note the Client ID** and **Client Secret** (for user authentication)
4. **Install the app** on your account/organization

### 3. Update .env File

Add these variables to your `.env` file:

```bash
# GitHub App Configuration
GITHUB_APP_ID=123456
GITHUB_APP_PRIVATE_KEY_PATH=/path/to/your-app.pem
GITHUB_APP_CLIENT_ID=Iv1.1234567890abcdef
GITHUB_APP_CLIENT_SECRET=your_client_secret_here
GITHUB_APP_INSTALLATION_ID=12345678  # Optional: set after installing

# Keep for backwards compatibility
GITHUB_INSTANCE=github.com
RUNNER_TAG=dev
BASE_URL=http://localhost:3000/ghrunners
USE_DOCKER_IN_DOCKER=true
SESSION_SECRET=your_session_secret_here
```

### 4. Get Installation ID

After installing the app on your account/organization:
- Go to: https://github.com/settings/installations
- Click on your app installation
- The URL will be: `https://github.com/settings/installations/INSTALLATION_ID`
- Copy the `INSTALLATION_ID` and add it to your `.env` file

Or use the API:
```bash
# Using your app JWT token
gh api /app/installations
```

## Authentication Flow Differences

### OAuth App Flow (Current)
1. User clicks "Login"
2. Redirected to GitHub OAuth authorize
3. User grants access
4. Callback receives code
5. Exchange code for access_token
6. Use access_token for API calls as the user

### GitHub App Flow (New)
1. **User Authentication** (similar to OAuth):
   - User clicks "Login"
   - Redirected to GitHub App authorization
   - User grants access
   - Callback receives code
   - Exchange code for user access_token

2. **App Installation Token** (for runner management):
   - App authenticates with JWT (signed with private key)
   - Gets installation access token
   - Use installation token for runner API calls
   - Tokens expire after 1 hour (auto-refresh)

## Code Changes Required

The main changes will be in `server.js`:
1. Add GitHub App JWT authentication
2. Add installation token management
3. Update OAuth flow to use GitHub App endpoints
4. Add webhook handler for installation events

Would you like me to implement these changes?
