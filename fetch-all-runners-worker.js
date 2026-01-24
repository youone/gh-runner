const { parentPort, workerData } = require('worker_threads');
const { Octokit } = require('@octokit/rest');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

/**
 * Worker thread to fetch all self-hosted runners from all accessible repositories
 * and scan local runners directory
 * Input: { token, githubInstance }
 * Output: Summary of GitHub runners and local runners with comparison
 */

// Helper to send log messages to parent
function log(message) {
  parentPort.postMessage({
    type: 'log',
    message: message
  });
}

async function fetchAllRunners(token, githubInstance = 'github.com', localRunners = []) {
  const baseUrl = githubInstance === 'github.com'
    ? 'https://api.github.com'
    : `https://${githubInstance}/api/v3`;

  // Configure HTTPS agent to accept self-signed certificates
  const agent = new https.Agent({
    rejectUnauthorized: false
  });

  const octokit = new Octokit({
    auth: token,
    baseUrl,
    request: {
      agent: agent
    }
  });

  const allRunners = [];
  
  try {
    // Extract unique repository names from local runners
    const repoNames = new Set();
    log(`\n🔎 Extracting repositories from ${localRunners.length} local runners...`);
    for (const localRunner of localRunners) {
      log(`  - Runner: ${localRunner.name}, gitHubUrl: ${localRunner.gitHubUrl || 'N/A'}`);
      if (localRunner.gitHubUrl) {
        // Parse repository from gitHubUrl like "https://github.com/owner/repo"
        const match = localRunner.gitHubUrl.match(/\/([^\/]+\/[^\/]+)$/);
        if (match) {
          log(`    ✅ Extracted repo: ${match[1]}`);
          repoNames.add(match[1]);
        } else {
          log(`    ❌ Could not parse repo from: ${localRunner.gitHubUrl}`);
        }
      }
    }

    if (repoNames.size === 0) {
      log('⚠️  No repositories found in local runners, skipping GitHub API scan');
      return allRunners;
    }

    log(`🔍 Scanning ${repoNames.size} repositories from local runners...`);

    // Fetch runners only for repositories that have local runners
    for (const repoFullName of repoNames) {
      try {
        const [owner, repoName] = repoFullName.split('/');
        
        log(`🔍 Checking runners in ${repoFullName}...`);
        
        const response = await octokit.actions.listSelfHostedRunnersForRepo({
          owner,
          repo: repoName
        });

        log(`📦 Response for ${repoFullName}: total_count=${response.data.total_count}, runners=${response.data.runners.length}`);
        
        if (response.data.runners.length > 0) {
          log(`✅ Found ${response.data.runners.length} runner(s) in ${repoFullName}:`);
          
          // Add repository context to each runner
          response.data.runners.forEach(runner => {
            log(`   - ${runner.name} (id=${runner.id}, status=${runner.status}, busy=${runner.busy})`);
            const runnerData = {
              repository: repoFullName,
              repository_id: response.data.total_count,
              repository_private: true, // We don't have repo details, assume private
              runner_id: runner.id,
              runner_name: runner.name,
              runner_status: runner.status,
              runner_busy: runner.busy,
              runner_os: runner.os,
              runner_labels: runner.labels.map(l => l.name),
              runner_connected_at: runner.connected_at || null
            };
            log(`     ➕ Adding to allRunners: ${JSON.stringify(runnerData)}`);
            allRunners.push(runnerData);
          });
        } else {
          log(`⚠️  No runners found in ${repoFullName}`);
        }
      } catch (error) {
        // Skip repositories where we don't have Actions access
        if (error.status === 403 || error.status === 404) {
          log(`⚠️  No Actions access for ${repoFullName} (${error.status})`);
        } else {
          log(`❌ Error fetching runners for ${repoFullName}: ${error.message}`);
        }
      }
    }

    log(`\n📊 Total runners found: ${allRunners.length}`);
    log(`🔍 Returning allRunners array with ${allRunners.length} items:`);
    allRunners.forEach((r, idx) => {
      log(`  [${idx}] runner_name: ${r.runner_name}, repository: ${r.repository}`);
    });
    return allRunners;
    
  } catch (error) {
    log(`❌ Error fetching repositories: ${error.message}`);
    throw error;
  }
}

async function scanLocalRunners() {
  const runnersDir = '/home/runner/runners';
  const localRunners = [];
  
  try {
    log(`\n🔍 Scanning local runners directory: ${runnersDir}`);
    
    if (!fs.existsSync(runnersDir)) {
      log(`⚠️  Directory ${runnersDir} does not exist`);
      return localRunners;
    }
    
    // Check for running run.sh processes
    const runningProcesses = new Map();
    try {
      const output = execSync('pgrep -f "run.sh" | head -5', { encoding: 'utf8' });
      const pids = output.trim().split('\n').filter(pid => pid);
      
      log(`🔍 Found ${pids.length} run.sh process(es)`);
      
      for (const pid of pids) {
        try {
          const cwd = execSync(`readlink /proc/${pid}/cwd`, { encoding: 'utf8' }).trim();
          const runnerName = path.basename(cwd);
          runningProcesses.set(runnerName, parseInt(pid));
          log(`  ✅ Runner ${runnerName} is running (PID: ${pid})`);
        } catch (error) {
          // Process might have died or we can't read its cwd
        }
      }
    } catch (error) {
      // No processes found or pgrep failed
      log(`⚠️  No running run.sh processes found`);
    }
    
    const entries = fs.readdirSync(runnersDir);
    log(`📁 Found ${entries.length} entries in runners directory`);
    
    for (const entry of entries) {
      const entryPath = path.join(runnersDir, entry);
      const stat = fs.statSync(entryPath);
      
      if (stat.isDirectory()) {
        const isRunning = runningProcesses.has(entry);
        const pid = runningProcesses.get(entry) || null;
        
        const runnerInfo = {
          name: entry,
          path: entryPath,
          created: stat.birthtime,
          modified: stat.mtime,
          hasConfig: fs.existsSync(path.join(entryPath, '.runner')),
          hasCredentials: fs.existsSync(path.join(entryPath, '.credentials')),
          hasRunScript: fs.existsSync(path.join(entryPath, 'run.sh')),
          isRunning: isRunning,
          pid: pid
        };
        
        // Try to read .runner file for additional info
        if (runnerInfo.hasConfig) {
          try {
            let runnerConfig = fs.readFileSync(path.join(entryPath, '.runner'), 'utf8');
            // Remove BOM if present
            if (runnerConfig.charCodeAt(0) === 0xFEFF) {
              runnerConfig = runnerConfig.slice(1);
            }
            // Remove any leading/trailing whitespace
            runnerConfig = runnerConfig.trim();
            const config = JSON.parse(runnerConfig);
            runnerInfo.agentId = config.agentId || null;
            runnerInfo.agentName = config.agentName || null;
            runnerInfo.poolId = config.poolId || null;
            runnerInfo.serverUrl = config.serverUrl || null;
            runnerInfo.gitHubUrl = config.gitHubUrl || null;
          } catch (error) {
            log(`⚠️  Could not read config for ${entry}: ${error.message}`);
          }
        }
        
        localRunners.push(runnerInfo);
        const statusIcon = runnerInfo.isRunning ? '🟢' : '⚫';
        log(`  ${statusIcon} ${entry} (config: ${runnerInfo.hasConfig}, credentials: ${runnerInfo.hasCredentials}, running: ${runnerInfo.isRunning}${runnerInfo.pid ? `, PID: ${runnerInfo.pid}` : ''})`);
      }
    }
    
    log(`📊 Total local runners found: ${localRunners.length}`);
    return localRunners;
    
  } catch (error) {
    log(`❌ Error scanning local runners: ${error.message}`);
    return localRunners;
  }
}

// Execute the worker
(async () => {
  try {
    const { token, githubInstance } = workerData;
    
    if (!token) {
      throw new Error('GitHub token is required');
    }

    log(`🚀 Starting runner fetch for instance: ${githubInstance || 'github.com'}`);
    
    // Scan local runners first to get repository list
    const localRunners = await scanLocalRunners();
    
    // Fetch GitHub runners only for repositories that have local runners
    const githubRunners = await fetchAllRunners(token, githubInstance, localRunners);
    
    // Create summary comparing GitHub and local runners
    const summary = {
      github: {
        total: githubRunners.length,
        by_repository: {},
        runners: githubRunners
      },
      local: {
        total: localRunners.length,
        configured: localRunners.filter(r => r.hasConfig && r.hasCredentials).length,
        unconfigured: localRunners.filter(r => !r.hasConfig || !r.hasCredentials).length,
        running: localRunners.filter(r => r.isRunning).length,
        stopped: localRunners.filter(r => !r.isRunning).length,
        runners: localRunners
      },
      comparison: {
        github_only: [],
        local_only: [],
        matched: []
      }
    };
    
    // Group GitHub runners by repository
    githubRunners.forEach(runner => {
      if (!summary.github.by_repository[runner.repository]) {
        summary.github.by_repository[runner.repository] = [];
      }
      summary.github.by_repository[runner.repository].push(runner.runner_name);
    });
    
    // Compare runners
    const githubRunnerNames = new Set(githubRunners.map(r => r.runner_name));
    const localRunnerNames = new Set(localRunners.map(r => r.name));
    
    githubRunners.forEach(gr => {
      if (localRunnerNames.has(gr.runner_name)) {
        summary.comparison.matched.push(gr.runner_name);
      } else {
        summary.comparison.github_only.push({
          name: gr.runner_name,
          repository: gr.repository,
          status: gr.runner_status
        });
      }
    });
    
    localRunners.forEach(lr => {
      if (!githubRunnerNames.has(lr.name)) {
        summary.comparison.local_only.push({
          name: lr.name,
          configured: lr.hasConfig && lr.hasCredentials
        });
      }
    });
    
    log('\n📊 === SCAN SUMMARY ===');
    log(`GitHub Runners: ${summary.github.total}`);
    if (summary.github.total > 0) {
      log(`  GitHub runner names: ${githubRunners.map(r => r.runner_name).join(', ')}`);
    }
    log(`Local Runners: ${summary.local.total} (${summary.local.configured} configured, ${summary.local.unconfigured} unconfigured, ${summary.local.running} running, ${summary.local.stopped} stopped)`);
    if (summary.local.total > 0) {
      log(`  Local runner names: ${localRunners.map(r => r.name).join(', ')}`);
    }
    log(`\nComparison:`);
    log(`  - Matched (in both): ${summary.comparison.matched.length}`);
    if (summary.comparison.matched.length > 0) {
      log(`    Names: ${summary.comparison.matched.join(', ')}`);
    }
    log(`  - GitHub only: ${summary.comparison.github_only.length}`);
    log(`  - Local only: ${summary.comparison.local_only.length}`);
    
    // Read runners.json file if it exists
    const runnersJsonPath = '/home/runner/runners.json';
    let fileData = null;
    try {
      if (fs.existsSync(runnersJsonPath)) {
        log(`\n📄 Reading ${runnersJsonPath}...`);
        const fileContent = fs.readFileSync(runnersJsonPath, 'utf8');
        fileData = JSON.parse(fileContent);
        log(`✅ Loaded ${Object.keys(fileData).length} runner record(s) from file`);
      } else {
        log(`⚠️  File ${runnersJsonPath} does not exist`);
      }
    } catch (error) {
      log(`❌ Error reading runners.json: ${error.message}`);
    }
    
    // Add file data to summary
    summary.file = fileData;
    
    log(`\n📤 Sending results to parent thread...`);
    log(`   - GitHub runners count: ${githubRunners.length}`);
    log(`   - Local runners count: ${localRunners.length}`);
    log(`   - Matched count: ${summary.comparison.matched.length}`);
    
    // Send results back to parent thread
    const resultMessage = {
      success: true,
      data: summary,
      count: githubRunners.length
    };
    log(`📦 Message payload - summary.github.runners length: ${summary.github.runners.length}`);
    parentPort.postMessage(resultMessage);
    
  } catch (error) {
    // Send error back to parent thread
    parentPort.postMessage({
      success: false,
      error: error.message
    });
  }
})();
