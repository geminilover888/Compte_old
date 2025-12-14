module.exports = {
    apps: [{
        name: "compte-backend",
        script: "./node_modules/fastify-cli/cli.js",
        args: "start -l info dist/app.js",
        env: {
            NODE_ENV: "production",
            // Add other environment variables here if needed, or PM2 will inherit them
        }
    }]
}
