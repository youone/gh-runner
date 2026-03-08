# Quick Start: GitHub App Setup

## Steps to Switch to GitHub App

### 1. Create GitHub App
Visit: https://github.com/settings/apps/new

Fill in:
- **Name**: `GitHub Runner Manager` (or your choice)
- **Homepage URL**: `http://localhost:3000/ghrunners`
- **Callback URL**: `http://localhost:3000/ghrunners/auth/github/callback`
- **Webhook URL**: `http://localhost:3000/ghrunners/webhook` (optional)
- **Repository permissions**:
  - Actions: Read & Write
  - Administration: Read & Write
- **Install on**: "Only on this account"

### 2. After Creation
1. Note the **App ID** (shown at top of settings page)
2. Note the **Client ID** (in "OAuth credentials" section)
3. Generate **Client Secret** (click "Generate a new client secret")
4. Generate **Private Key** (scroll down, click "Generate a private key")
   - Downloads a `.pem` file

### 3. Install the App
1. Go to: https://github.com/settings/installations
2. Click "Install" next to your app
3. Choose which repositories to grant access
4. Note the **Installation ID** from the URL: 
   `https://github.com/settings/installations/INSTALLATION_ID`

### 4. Update Your .env File
```bash
# GitHub App Configuration
GITHUB_APP_ID=123456
GITHUB_APP_CLIENT_ID=Iv1.abc123def456
GITHUB_APP_CLIENT_SECRET=your_client_secret_here
GITHUB_APP_INSTALLATION_ID=12345678
GITHUB_APP_PRIVATE_KEY_PATH=./certs/your-app-name.pem

# Common settings
SESSION_SECRET=48b9c031d5c05a5c1bf5ebe08c62262aa47dc8943939e4b7a9e18199e922a593
GITHUB_INSTANCE=github.com
RUNNER_TAG=dev
BASE_URL=http://localhost:3000/ghrunners
USE_DOCKER_IN_DOCKER=true
```

### 5. Place Private Key
Move the downloaded `.pem` file to:
```
./certs/your-app-name.pem
```

Or base64 encode it for environment variable:
```powershell
# Windows PowerShell
$content = Get-Content -Path "path\to\your-app.pem" -Raw
$bytes = [System.Text.Encoding]::UTF8.GetBytes($content)
$base64 = [Convert]::ToBase64String($bytes)
Write-Host $base64
```

Then add to .env:
```bash
GITHUB_APP_PRIVATE_KEY=LS0tLS1CRUdJTiBSU0EgUFJJVkFURSBLRVktLS0tLQ...
```

### 6. Install Dependencies
```powershell
npm install
```

### 7. Update Docker Compose
The docker-compose.yml will need to include the new environment variables:
```yaml
environment:
  - GITHUB_APP_ID=${GITHUB_APP_ID}
  - GITHUB_APP_CLIENT_ID=${GITHUB_APP_CLIENT_ID}
  - GITHUB_APP_CLIENT_SECRET=${GITHUB_APP_CLIENT_SECRET}
  - GITHUB_APP_INSTALLATION_ID=${GITHUB_APP_INSTALLATION_ID}
  - GITHUB_APP_PRIVATE_KEY=${GITHUB_APP_PRIVATE_KEY}
```

Or mount the private key file:
```yaml
volumes:
  - ./certs:/certs
```

### 8. Test It
```powershell
docker compose down
docker compose up
```

Visit: http://localhost:3000/ghrunners

## Verification

Check the logs for:
```
✅ GitHub App private key loaded
✅ GitHub App authentication configured
```

## Benefits You Get

✅ **Higher rate limits**: 5,000 requests/hour per installation  
✅ **Better security**: Tokens expire after 1 hour (auto-refresh)  
✅ **Granular permissions**: Only what you need  
✅ **Installation scoped**: Works across repos where installed  
✅ **Webhook support**: Get notified of events  

## Need Help?

See [GITHUB_APP_SETUP.md](./GITHUB_APP_SETUP.md) for detailed documentation.
