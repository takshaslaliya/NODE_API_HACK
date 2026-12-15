module.exports = {
    apps: [{
        name: 'splitease',
        cwd: __dirname,
        script: 'server.js',
        instances: 1,
        exec_mode: 'fork',
        watch: false,
        autorestart: true,
        exp_backoff_restart_delay: 2000,
        env: { NODE_ENV: 'production' }
    }]
};
