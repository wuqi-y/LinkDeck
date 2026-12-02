module.exports = {
  apps: [
    {
      name: 'remote-ssh-server',
      cwd: __dirname,
      script: './server/index.mjs',
      interpreter: 'node',
      // Keep secrets in .env; Node reads it anew on every process start.
      node_args: ['--env-file=.env'],
      env: { NODE_ENV: 'production' },

      // Device sockets, Web logins and input locks are held in one process.
      // Cluster mode would split that state across workers and break routing.
      exec_mode: 'fork',
      instances: 1,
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
