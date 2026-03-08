require('dotenv').config();
const GitHubAppAuth = require('./githubAppAuth.js');

const auth = new GitHubAppAuth();

console.log('🔍 Fetching GitHub App installations...\n');

auth.getInstallations()
  .then(installations => {
    console.log(`✅ Found ${installations.length} installation(s):\n`);
    installations.forEach(inst => {
      console.log(`  📦 Installation ID: ${inst.id}`);
      console.log(`     Account: ${inst.account.login} (${inst.account.type})`);
      console.log(`     Repository Selection: ${inst.repository_selection}`);
      console.log(`     Created: ${inst.created_at}`);
      console.log('');
    });
  })
  .catch(err => {
    console.error('❌ Error:', err.message);
    if (err.response) {
      console.error('   Response:', err.response.data);
    }
  });
