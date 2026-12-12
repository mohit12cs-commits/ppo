module.exports = {
  apps: [
    {
      name: 'ppo',
      script: './node_modules/.bin/tsx',
      args: 'server.ts',
      cwd: '/var/www/ppo',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production',
        PORT: 3002,
      },
    },
  ],
};
