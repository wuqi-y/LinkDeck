const path = require('node:path');

module.exports = {
  apps: [
    {
      name: 'remote-ssh-server',
      cwd: __dirname,
      script: './dist/server/index.mjs',
      interpreter: 'node',
      // Use an absolute path because cluster workers evaluate execArgv in the
      // PM2 daemon's cwd before ProcessContainer switches to `cwd`.
      node_args: [`--env-file=${path.join(__dirname, '.env')}`],
      env: { NODE_ENV: 'production' },

      // Cluster mode enables zero-downtime `pm2 reload`, while keeping instances at 1
      // because device sockets, Web device authorizations, and input locks live in process memory.
      // Do not scale instances above 1 without moving that state to shared storage.
      exec_mode: 'cluster',
      instances: 1,
      wait_ready: true,
      listen_timeout: 10000,
      watch: false,
      autorestart: true,
      min_uptime: '10s',
      max_restarts: 10,
      restart_delay: 3000,
      max_memory_restart: '256M',
      // Server gives WebSockets 1.5 seconds to close before terminating them.
      kill_timeout: 5000,
      time: true,
    },
  ],
};
