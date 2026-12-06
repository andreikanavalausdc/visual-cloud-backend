function service(name) {
  return {
    name: 'visual-cloud-' + name,
    namespace: 'visual-cloud-backend',
    cwd: __dirname,
    script: './dist/apps/' + name + '/apps/' + name + '/src/main.js',
    node_args: ['--env-file=envs/.env.' + name],
    watch: false,
    autorestart: true,
    vizion: false,
    max_memory_restart: '512M',
  };
}

module.exports = {
  apps: [service('users'), service('auth'), service('workflows'), service('uploads'), service('runs')],
};
